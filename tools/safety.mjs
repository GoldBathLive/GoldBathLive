/* Shared moderation wrapper powered by @q78kg/mint-filter + fwwdn/sensitive-stop-words. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMintFilter } from '@q78kg/mint-filter';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEXICON_DIR = process.env.SENSITIVE_LEXICON_DIR || path.join(ROOT, 'vendor/sensitive-stop-words');
const CUSTOM_BLOCKLIST = process.env.CUSTOM_BLOCKLIST_PATH || path.join(ROOT, 'knowledge/custom_blocklist.txt');

const LEXICON_FILES = [
  '政治类.txt',
  '色情类.txt',
  '涉枪涉爆违法信息关键词.txt',
  '网址.txt',
];

const SAFE_SITE_RE = /(?:https?:\/\/)?(?:www\.)?(?:goldbach\.tech|movan\.tech\/goldbach)(?:\/[^\s，。！？]*)?/gi;
const AD_SPAM_RE = /(?:https?:\/\/|www\.[a-z0-9-]+\.[a-z]{2,}|加[微vV信]|(?:vx|wx|威信|微芯)[:：]?\s*[a-z0-9_-]{5,}|扫码领|刷单|日结兼职|代刷|博彩|赌博|裸聊|约炮|色情网站)/i;
const WATER_RE = /^(?:[62109hH哈啊哦嗯呵草笑牛妙赞顶冲冲冲!！?？.。,，~～\s]+|(.)\1{2,}|(?:\[[^\]\r\n]{1,10}\]\s*)+)$/;

function readWordFile(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, 'utf-8');
  const words = [];
  for (const line of raw.split(/\r?\n/)) {
    const clean = line.trim().replace(/^[,，;；]+|[,，;；]+$/g, '').trim();
    if (!clean || clean.startsWith('#') || clean.length < 2) continue;
    words.push(clean.toLowerCase());
  }
  return words;
}

function buildFilter() {
  const wordSet = new Set();
  for (const name of LEXICON_FILES) {
    for (const w of readWordFile(path.join(LEXICON_DIR, name))) wordSet.add(w);
  }
  for (const w of readWordFile(CUSTOM_BLOCKLIST)) wordSet.add(w);
  const words = [...wordSet];
  return {
    filter: words.length ? createMintFilter(words) : null,
    count: words.length,
  };
}

let state = buildFilter();

export function reloadSafety() {
  state = buildFilter();
  return safetyStats();
}

export function safetyStats() {
  return { loaded: Boolean(state.filter), words: state.count };
}

function normalizeForCheck(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, '');
}

export function checkUnsafe(text) {
  const raw = String(text || '').trim();
  if (!raw) return { unsafe: false, words: [], reason: '' };
  const stripped = raw.replace(SAFE_SITE_RE, '');
  if (AD_SPAM_RE.test(stripped)) return { unsafe: true, words: ['ad_spam'], reason: '广告/违规链接' };
  const norm = normalizeForCheck(stripped);
  if (state.filter) {
    const res = state.filter.filter(norm);
    if (res && Array.isArray(res.words) && res.words.length > 0) {
      return { unsafe: true, words: res.words, reason: '敏感词拦截' };
    }
    // Also check with spaces/punctuation stripped between Chinese chars to defeat simple obfuscation
    const compact = norm.replace(/[\s*_·•\-~|]+/g, '');
    if (compact !== norm) {
      const res2 = state.filter.filter(compact);
      if (res2 && Array.isArray(res2.words) && res2.words.length > 0) {
        return { unsafe: true, words: res2.words, reason: '敏感词拦截' };
      }
    }
  }
  return { unsafe: false, words: [], reason: '' };
}

export function sanitizeNickname(name, fallback = '热心观众') {
  const raw = String(name || '').trim().replace(/[\r\n\t]+/g, ' ').slice(0, 24);
  if (!raw) return fallback;
  if (checkUnsafe(raw).unsafe) return fallback;
  return raw;
}

export function isWaterDanmaku(text) {
  const s = String(text || '').trim();
  if (!s) return true;
  if (s.length <= 1) return true;
  return WATER_RE.test(s);
}
