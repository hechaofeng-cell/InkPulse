'use strict';

const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const siriVoices = new Map([
  ['siri-zh', 'com.apple.siri.natural.Linfei'],
  ['siri-us', 'com.apple.siri.natural.Simone'],
  ['siri-uk', 'com.apple.siri.natural.Martha']
]);

async function localSpeech(text, voice, signal) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inkpulse-'));
  try {
    const file = path.join(dir, 'speech.wav');
    const identifier = siriVoices.get(voice);
    const args = identifier
      ? [path.join(__dirname, 'siri-voice.swift'), identifier, file]
      : ['-v', voice, '-o', file, '--data-format=LEI16@22050'];
    // Keep selected document contents out of command-line arguments.
    const run = promisify(execFile)(identifier ? '/usr/bin/swift' : '/usr/bin/say',
      args, { signal, timeout: 30000 });
    run.child.stdin.on('error', () => {});
    run.child.stdin.end(identifier ? text : text.replace(/\[\[/g, '［［'));
    await run;
    return await fs.readFile(file);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function serveSpeech(res, body, sendJson) {
  const { text, voice } = body || {};
  if (typeof text !== 'string' || !text.trim() || text.length > 600 ||
      !(siriVoices.has(voice) || ['Tingting', 'Samantha'].includes(voice))) {
    return sendJson(res, 400, { error: '请检查朗读文本或音色，每段最多 600 字符。' });
  }
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  try {
    const audio = await localSpeech(text, voice, controller.signal);
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
    res.end(audio);
  } catch {
    if (!res.destroyed) sendJson(res, 502, { error: siriVoices.has(voice)
      ? '当前 Siri 音色不可用，请切换到系统普通话或美式英语。'
      : '本地合成失败，请检查 Mac 是否已安装对应语音。' });
  }
}

module.exports = { serveSpeech };
