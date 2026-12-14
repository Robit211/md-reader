// vendor 打包入口：marked-emoji + gemoji 数据 → IIFE（导出工厂函数）
const mod = require('marked-emoji');
const gemojiMod = require('gemoji');

const markedEmoji = mod.markedEmoji || mod.default || mod;
// gemoji v8 的 CJS 导出是 { gemoji, nameToEmoji, emojiToName }
const gemojiList = gemojiMod.gemoji || gemojiMod.default || gemojiMod;

const emojis = {};
for (const g of gemojiList) {
  for (const name of g.names || []) emojis[name] = g.emoji;
}

// 默认 renderer 会输出 <img src="🎉">（坏图），这里改为直接输出表情字符
module.exports = () => markedEmoji({ emojis, renderer: (token) => token.emoji });
