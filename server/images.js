'use strict';

const { normalizeChatEndpoint } = require('./config-store');
const { buildAuthHeaders } = require('./llm-proxy');

// Use only the selected saved account. Do not follow redirects or fetch provider-supplied URLs.
async function generatePicture(config, body, signal) {
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt || prompt.length > 8000) throw new Error('请输入 1 至 8000 字的图片描述。');
  if (body.expectedUrl !== config.apiUrl || body.model !== config.imageModel) {
    throw new Error('生图接口已更改，请刷新设置后再试。');
  }
  const endpoint = new URL(normalizeChatEndpoint(config.apiUrl));
  if (!/\/chat\/completions\/?$/.test(endpoint.pathname)) throw new Error('请选择兼容 Images API 的服务地址。');
  endpoint.pathname = endpoint.pathname.replace(/\/chat\/completions\/?$/, '/images/generations');
  const response = await fetch(endpoint, {
    method: 'POST', redirect: 'error', signal,
    headers: { ...buildAuthHeaders(config), Accept: 'application/json' },
    body: JSON.stringify({ model: config.imageModel, prompt, n: 1,
      size: ['1024x1024', '1536x1024', '1024x1536'].includes(body.size) ? body.size : '1024x1024' })
  });
  if (!response.ok) throw new Error('生成失败（HTTP ' + response.status + '），请检查生图模型、额度及接口权限。');
  const data = await response.json();
  const encoded = data.data?.[0]?.b64_json;
  if (typeof encoded !== 'string' || encoded.length > 28 * 1024 * 1024) {
    throw new Error('需要接口返回 20 MB 以内的 b64_json 图片。');
  }
  const bytes = Buffer.from(encoded, 'base64');
  const png = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  const jpeg = bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
  if (!png && !jpeg) throw new Error('请使用返回 PNG 或 JPEG 的生图接口。');
  return { image: 'data:image/' + (png ? 'png' : 'jpeg') + ';base64,' + bytes.toString('base64') };
}

module.exports = { generatePicture };
