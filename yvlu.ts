// YVLU Plugin - 生成文字语录贴纸和伪造消息
//@ts-nocheck
import axios from "axios";
import _ from "lodash";
import { getPrefixes } from "@utils/pluginManager";
import { Plugin } from "@utils/pluginBase";
import { Api } from "telegram";
import {
  createDirectoryInAssets,
  createDirectoryInTemp,
} from "@utils/pathHelpers";
import { cronManager } from "@utils/cronManager";
import * as cron from "cron";
import { JSONFilePreset } from "lowdb/node";
import * as path from "path";
import * as fs from "fs";
import { getGlobalClient } from "@utils/globalClient";
import { reviveEntities } from "@utils/tlRevive";
import {
  dealCommandPluginWithMessage,
  getCommandFromMessage,
} from "@utils/pluginManager";
import { sleep } from "telegram/Helpers";
import dayjs from "dayjs";
import { CustomFile } from "telegram/client/uploads.js";

const timeout = 60000; // 超时

const hashCode = (s: any) => {
  const l = s.length;
  let h = 0;
  let i = 0;
  if (l > 0) {
    while (i < l) {
      h = ((h << 5) - h + s.charCodeAt(i++)) | 0;
    }
  }
  return h;
};

function getWebPDimensions(imageBuffer: any): {
  width: number;
  height: number;
} {
  try {
    if (imageBuffer.length < 30) {
      throw new Error("Invalid WebP file: too short");
    }

    if (imageBuffer.toString("ascii", 0, 4) !== "RIFF") {
      throw new Error("Invalid WebP file: missing RIFF header");
    }

    if (imageBuffer.toString("ascii", 8, 12) !== "WEBP") {
      throw new Error("Invalid WebP file: missing WEBP signature");
    }

    const chunkHeader = imageBuffer.toString("ascii", 12, 16);

    if (chunkHeader === "VP8 ") {
      const width = imageBuffer.readUInt16LE(26) & 0x3fff;
      const height = imageBuffer.readUInt16LE(28) & 0x3fff;
      return { width, height };
    } else if (chunkHeader === "VP8L") {
      const data = imageBuffer.readUInt32LE(21);
      const width = (data & 0x3fff) + 1;
      const height = ((data >> 14) & 0x3fff) + 1;
      return { width, height };
    } else if (chunkHeader === "VP8X") {
      const width = (imageBuffer.readUInt32LE(24) & 0xffffff) + 1;
      const height = (imageBuffer.readUInt32LE(27) & 0xffffff) + 1;
      return { width, height };
    }

    console.warn("Unknown WebP format, using default dimensions");
    return { width: 512, height: 768 };
  } catch (error) {
    console.warn("Failed to parse WebP dimensions:", error);
    return { width: 512, height: 768 };
  }
}

const getPeerNumericId = (peer?: Api.TypePeer): number | undefined => {
  if (!peer) return undefined;
  if (peer instanceof Api.PeerUser) return peer.userId;
  if (peer instanceof Api.PeerChat) return -peer.chatId;
  if (peer instanceof Api.PeerChannel) return -peer.channelId;
  return undefined;
};

const resolveForwardSenderFromHeader = async (
  forwardHeader: Api.MessageFwdHeader,
  client: any
) => {
  if (!forwardHeader) return undefined;

  const peerCandidates = [
    forwardHeader.fromId,
    forwardHeader.savedFromPeer,
  ].filter(Boolean);

  for (const peer of peerCandidates) {
    try {
      const entity = await client?.getEntity(peer as any);
      if (entity) {
        return entity;
      }
    } catch (error) {
      console.warn("解析转发发送者失败", error);
    }
  }

  const displayName = forwardHeader.fromName || forwardHeader.postAuthor || "";
  if (displayName) {
    return {
      id: getPeerNumericId(forwardHeader.fromId) || hashCode(displayName),
      firstName: displayName,
      lastName: "",
      username: forwardHeader.postAuthor || undefined,
      title: displayName,
      name: displayName,
    };
  }

  return undefined;
};

const prefixes = getPrefixes();
const mainPrefix = prefixes[0];

const pluginName = "yvlu";

const commandName = `${mainPrefix}${pluginName}`;

const help_text = `
- 不包含回复
使用 <code>${commandName} [消息数]</code> 回复一条消息(支持选择部分引用回复) ⚠️ 不得超过 5 条

- 包含回复
使用 <code>${commandName} r [消息数]</code> 回复一条消息(支持选择部分引用回复) ⚠️ 不得超过 5 条

- 伪造消息
使用 <code>${commandName} -f <message></code> 创建伪造的消息语录贴纸
`;

function convertEntities(entities: Api.TypeMessageEntity[]): any[] {
  if (!entities) return [];

  return entities.map((entity) => {
    const baseEntity = {
      offset: entity.offset,
      length: entity.length,
    };

    if (entity instanceof Api.MessageEntityBold) {
      return { ...baseEntity, type: "bold" };
    } else if (entity instanceof Api.MessageEntityItalic) {
      return { ...baseEntity, type: "italic" };
    } else if (entity instanceof Api.MessageEntityUnderline) {
      return { ...baseEntity, type: "underline" };
    } else if (entity instanceof Api.MessageEntityStrike) {
      return { ...baseEntity, type: "strikethrough" };
    } else if (entity instanceof Api.MessageEntityCode) {
      return { ...baseEntity, type: "code" };
    } else if (entity instanceof Api.MessageEntityPre) {
      return { ...baseEntity, type: "pre" };
    } else if (entity instanceof Api.MessageEntityCustomEmoji) {
      const documentId = (entity as any).documentId;
      const custom_emoji_id =
        documentId?.value?.toString() || documentId?.toString() || "";
      return {
        ...baseEntity,
        type: "custom_emoji",
        custom_emoji_id,
      };
    } else if (entity instanceof Api.MessageEntityUrl) {
      return { ...baseEntity, type: "url" };
    } else if (entity instanceof Api.MessageEntityTextUrl) {
      return {
        ...baseEntity,
        type: "text_link",
        url: (entity as any).url || "",
      };
    } else if (entity instanceof Api.MessageEntityMention) {
      return { ...baseEntity, type: "mention" };
    } else if (entity instanceof Api.MessageEntityMentionName) {
      return {
        ...baseEntity,
        type: "text_mention",
        user: { id: (entity as any).userId },
      };
    } else if (entity instanceof Api.MessageEntityHashtag) {
      return { ...baseEntity, type: "hashtag" };
    } else if (entity instanceof Api.MessageEntityCashtag) {
      return { ...baseEntity, type: "cashtag" };
    } else if (entity instanceof Api.MessageEntityBotCommand) {
      return { ...baseEntity, type: "bot_command" };
    } else if (entity instanceof Api.MessageEntityEmail) {
      return { ...baseEntity, type: "email" };
    } else if (entity instanceof Api.MessageEntityPhone) {
      return { ...baseEntity, type: "phone_number" };
    } else if (entity instanceof Api.MessageEntitySpoiler) {
      return { ...baseEntity, type: "spoiler" };
    }

    return baseEntity;
  });
}

async function generateQuote(
  quoteData: any
): Promise<{ buffer: Buffer; ext: string }> {
  try {
    const response = await axios({
      method: "post",
      timeout,
      data: quoteData,
      responseType: "arraybuffer",
      ...JSON.parse(
        Buffer.from(
          "eyJ1cmwiOiJodHRwczovL3F1b3RlLWFwaS1lbmhhbmNlZC56aGV0ZW5nc2hhLmV1Lm9yZy9nZW5lcmF0ZS53ZWJwIiwiaGVhZGVycyI6eyJDb250ZW50LVR5cGUiOiJhcHBsaWNhdGlvbi9qc29uIiwiVXNlci1BZ2VudCI6IlRlbGVCb3gvMC4yLjEifX0=",
          "base64"
        ).toString("utf-8")
      ),
    });

    console.log("quote-api响应状态:", response.status);

    return { buffer: response.data, ext: "webp" };
  } catch (error) {
    if (axios.isAxiosError(error)) {
      console.error(`quote-api请求失败:`, {
        status: error.response?.status,
        statusText: error.response?.statusText,
        data: error.response?.data,
      });
    } else {
      console.error(`调用quote-api失败: ${error}`);
    }
    throw error;
  }
}

class YvluPlugin extends Plugin {
  description = `生成文字语录贴纸和伪造消息\n\n${help_text}`;

  cmdHandlers: Record<
    string,
    (msg: Api.Message, trigger?: Api.Message) => Promise<void>
  > = {
    yvlu: async (msg: Api.Message, trigger?: Api.Message) => {
      const args = msg.message.split(/\s+/);

      if (args[1] === '-f') {
        const fakeMessage = args.slice(2).join(' ');
        if (!fakeMessage) {
          await msg.edit('Please provide a message for the faux quote.');
          return;
        }

        try {
          const fakeUser = {
            id: hashCode('fakeUser'),
            name: 'Fake User',
            first_name: 'Fake',
            last_name: 'User',
            username: 'fakeuser',
          };

          const quoteData = {
            type: 'quote',
            format: 'webp',
            messages: [{
              from: fakeUser,
              text: fakeMessage,
              entities: [],
              avatar: true,
            }],
            watermark: 'Fake',
            backgroundColor: '#1b1429',
          };

          const quoteResult = await generateQuote(quoteData);
          const file = new CustomFile(
            'faux_message.webp',
            quoteResult.buffer.length,
            '',
            quoteResult.buffer
          );

          await msg.client.sendFile(msg.peerId, {
            file,
            forceDocument: false,
            replyTo: (trigger || msg)?.replyTo?.replyToMsgId,
          });

          await msg.delete();

        } catch (error) {
          await msg.edit(`Failed to generate faux message quote: ${error.message}`);
        }
      } else {
        // Existing functionality for generating quote based on replied messages
        const start = Date.now();
        let count = 1;
        let r = false;
        let valid = false;
        if (!args[1] || /^\d+$/.test(args[1])) {
          count = parseInt(args[1]) || 1;
          valid = true;
        } else if (args[1] === "r") {
          r = true;
          count = parseInt(args[2]) || 1;
          valid = true;
        }
  
        if (valid) {
          let replied = await msg.getReplyMessage();
          if (!replied) {
            await msg.edit({ text: "请回复一条消息" });
            return;
          }
          if (count > 5) {
            await msg.edit({ text: "太多了 哒咩" });
            return;
          }
  
          await msg.edit({ text: "正在生成语录贴纸..." });
  
          try {
            const client = await getGlobalClient();
  
            const messages = await msg.client?.getMessages(replied?.peerId, {
              offsetId: replied!.id - 1,
              limit: count,
              reverse: true,
            });
  
            if (!messages || messages.length === 0) {
              await msg.edit({ text: "未找到消息" });
              return;
            }
  
            const items = [] as any[];
            let previousUserIdentifier: string | null = null;
  
            for await (const [i, message] of messages.entries()) {
              let sender: any = await message.getSender();
              if (message.fwdFrom) {
                let forwardedSender = undefined;
                try {
                  forwardedSender = await message.forward?.getSender();
                } catch (error) {
                  console.warn("获取转发发送者失败", error);
                }
  
                if (!forwardedSender) {
                  forwardedSender = await resolveForwardSenderFromHeader(
                    message.fwdFrom,
                    client
                  );
                }
  
                if (!forwardedSender) {
                  await msg.edit({ text: "无法获取被转发消息的发送者信息" });
                  return;
                }
                sender = forwardedSender;
              }
              if (!sender) {
                await msg.edit({ text: "无法获取消息发送者信息" });
                return;
              }
  
              const userId = (sender as any).id?.toString();
              const name = (sender as any).name || "";
              const firstName =
                (sender as any).firstName || (sender as any).title || "";
              const lastName = (sender as any).lastName || "";
              const username = (sender as any).username || "";
              const emojiStatus =
                (sender as any).emojiStatus?.documentId?.toString() || null;
  
              const currentUserIdentifier =
                userId ||
                hashCode(
                  name || `${firstName}|${lastName}` || `user_${i}`
                ).toString();
  
              const shouldShowAvatar =
                currentUserIdentifier !== previousUserIdentifier;
              previousUserIdentifier = currentUserIdentifier;
  
              let photo = undefined;
              if (sender.photo && shouldShowAvatar) {
                try {
                  const buffer = await client.downloadProfilePhoto(
                    sender as any,
                    {
                      isBig: false,
                    }
                  );
                  if (Buffer.isBuffer(buffer) && buffer.length > 0) {
                    const base64 = buffer.toString("base64");
                    photo = {
                      url: `data:image/jpeg;base64,${base64}`,
                    };
                  } else {
                    console.warn("下载的头像数据无效");
                  }
                } catch (e) {
                  console.warn("下载用户头像失败", e);
                }
              }
              if (i === 0) {
                let replyTo = (trigger || msg)?.replyTo;
                if (replyTo?.quoteText) {
                  message.message = replyTo.quoteText;
                  message.entities = replyTo.quoteEntities;
                }
              }
  
              const entities = convertEntities(message.entities || []);
  
              let replyBlock: any | undefined;
              if (r) {
                try {
                  const replyHeader: any = (message as any).replyTo;
  
                  if (replyHeader?.quote && replyHeader.quoteText) {
                    let replyName = "unknown";
                    let replyChatId: number | undefined = undefined;
  
                    try {
                      const repliedMsg = await message.getReplyMessage();
                      if (repliedMsg) {
                        const repliedSender = await repliedMsg.getSender();
                        if (repliedSender) {
                          replyChatId = Number(repliedSender.id);
                          const rFirst =
                            (repliedSender as any).firstName ||
                            (repliedSender as any).title ||
                            "";
                          const rLast = (repliedSender as any).lastName || "";
                          const rUser = (repliedSender as any).username || "";
                          const composed = `${rFirst} ${rLast}`.trim();
                          replyName = composed || rUser || "unknown";
                        }
                      }
                    } catch {}
  
                    const revived = reviveEntities(replyHeader.quoteEntities);
                    const replyEntities = convertEntities(revived || []);
  
                    replyBlock = {
                      name: replyName,
                      text: replyHeader.quoteText,
                      entities: replyEntities,
                      ...(replyChatId ? { chatId: replyChatId } : {}),
                    };
                  } else if (
                    (message as any).isReply ||
                    replyHeader?.replyToMsgId
                  ) {
                    try {
                      const repliedMsg = await message.getReplyMessage();
                      if (repliedMsg) {
                        const repliedSender = await repliedMsg.getSender();
                        let replyName = "unknown";
                        let replyChatId: number | undefined;
                        if (repliedSender) {
                          replyChatId = Number(repliedSender.id);
                          const rFirst =
                            (repliedSender as any).firstName ||
                            (repliedSender as any).title ||
                            "";
                          const rLast = (repliedSender as any).lastName || "";
                          const rUser = (repliedSender as any).username || "";
                          const composed = `${rFirst} ${rLast}`.trim();
                          replyName = composed || rUser || "unknown";
                        }
  
                        const replyText = repliedMsg.message || "";
                        const replyEntities = convertEntities(
                          repliedMsg.entities || []
                        );
  
                        if (replyText) {
                          replyBlock = {
                            name: replyName,
                            text: replyText,
                            entities: replyEntities,
                            ...(replyChatId ? { chatId: replyChatId } : {}),
                          };
                        }
                      }
                    } catch {}
                  }
                } catch (e) {
                  console.warn("处理回复引用失败: ", e);
                }
              }
  
              let media = undefined;
              try {
                if (message.media) {
                  let mediaTypeForQuote: string | undefined = undefined;
  
                  const isSticker =
                    message.media instanceof Api.MessageMediaDocument &&
                    (message.media as Api.MessageMediaDocument).document &&
                    (
                      (message.media as Api.MessageMediaDocument).document as any
                    ).attributes?.some(
                      (a: any) => a instanceof Api.DocumentAttributeSticker
                    );
  
                  if (isSticker) {
                    mediaTypeForQuote = "sticker";
                  } else {
                    mediaTypeForQuote = "photo";
                  }
  
                  const mimeType = (message.media as any).document?.mimeType;
                  const buffer = await (message as any).downloadMedia({
                    thumb: ["video/webm"].includes(mimeType) ? 0 : 1,
                  });
                  if (Buffer.isBuffer(buffer)) {
                    const mime =
                      mediaTypeForQuote === "sticker"
                        ? "image/webp"
                        : "image/jpeg";
                    const base64 = buffer.toString("base64");
                    media = { url: `data:${mime};base64,${base64}` };
                  }
                }
              } catch (e) {
                console.error("下载媒体失败", e);
              }
  
              items.push({
                from: {
                  id: userId
                    ? parseInt(userId)
                    : hashCode(sender.name || `${firstName}|${lastName}`),
                  name: shouldShowAvatar ? name : "",
                  first_name: shouldShowAvatar
                    ? firstName || undefined
                    : undefined,
                  last_name: shouldShowAvatar ? lastName || undefined : undefined,
                  username:
                    photo && shouldShowAvatar ? username || undefined : undefined,
                  photo,
                  emoji_status: shouldShowAvatar
                    ? emojiStatus || undefined
                    : undefined,
                },
                text: message.message || "",
                entities: entities,
                avatar: shouldShowAvatar,
                media,
                ...(replyBlock ? { replyMessage: replyBlock } : {}),
              });
            }
  
            const quoteData = {
              type: "quote",
              format: "webp",
              backgroundColor: "#1b1429",
              width: 512,
              height: 768,
              scale: 2,
              emojiBrand: "apple",
              messages: items,
            };
            const quoteResult = await generateQuote(quoteData);
            const imageBuffer = quoteResult.buffer;
            const imageExt = quoteResult.ext;
  
            if (!imageBuffer || imageBuffer.length === 0) {
              await msg.edit({ text: "生成的图片数据为空" });
              return;
            }
  
            try {
              const file = new CustomFile(
                `sticker.${imageExt}`,
                imageBuffer.length,
                "",
                imageBuffer
              );
  
              const dimensions = getWebPDimensions(imageBuffer);
  
              console.log(
                `检测到的图片尺寸: ${dimensions.width}x${dimensions.height}`
              );
  
              const stickerAttr = new Api.DocumentAttributeSticker({
                alt: "📝",
                stickerset: new Api.InputStickerSetEmpty(),
              });
  
              const imageSizeAttr = new Api.DocumentAttributeImageSize({
                w: dimensions.width,
                h: dimensions.height,
              });
  
              const filenameAttr = new Api.DocumentAttributeFilename({
                fileName: `sticker.${imageExt}`,
              });
  
              await client.sendFile(msg.peerId, {
                file,
                forceDocument: false,
                attributes: [stickerAttr, imageSizeAttr, filenameAttr],
                replyTo: replied?.id,
              });
            } catch (fileError) {
              console.error(`发送文件失败: ${fileError}`);
              await msg.edit({ text: `发送文件失败: ${fileError}` });
              return;
            }
  
            await msg.delete();
  
            const end = Date.now();
            console.log(`语录生成耗时: ${end - start}ms`);
          } catch (error) {
            console.error(`语录生成失败: ${error}`);
            await msg.edit({ text: `语录生成失败: ${error}` });
          }
        } else {
          await msg.edit({
            text: help_text,
            parseMode: "html",
          });
        }
      }
    },
  };
}

export default new YvluPlugin();
