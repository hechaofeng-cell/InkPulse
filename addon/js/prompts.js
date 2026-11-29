(function (global) {
  'use strict';

  const FALLBACK_PRESETS = [
    {
      id: 'polish',
      name: '智能润色',
      shortName: '润色',
      category: 'rewrite',
      instruction: '请润色以下文本，使其表达更自然、流畅、清晰且富有条理，保留原意和关键信息，不要编造事实。'
    },
    {
      id: 'fix',
      name: '语法纠错',
      shortName: '纠错',
      category: 'rewrite',
      instruction: '请修正以下文本中的错别字、标点错误、语病与不通顺之处，尽量保持原有句式、风格与用词，做最小必要修改。'
    },
    {
      id: 'concise',
      name: '精简提炼',
      shortName: '精简',
      category: 'rewrite',
      instruction: '请精简以下文本，去除冗余重复表达，保留全部核心要点，让句子更紧凑有力。'
    },
    {
      id: 'formal',
      name: '正式专业',
      shortName: '正式',
      category: 'rewrite',
      instruction: '请将以下文本改写为更正式、专业、得体的职场/公文书面表达，逻辑清晰、用词准确。'
    },
    {
      id: 'academic',
      name: '学术表达',
      shortName: '学术',
      category: 'rewrite',
      instruction: '请将以下文本改写为严谨、客观、规范的学术论文书面表达，避免口语化措辞，保持原有论点与专业术语准确。'
    },
    {
      id: 'expand',
      name: '丰富扩写',
      shortName: '扩写',
      category: 'rewrite',
      instruction: '请在保持核心观点不变的前提下，对以下文本进行适度补充和展开，使其更有说服力、细节更完整。'
    },
    {
      id: 'translate',
      name: '智能互译',
      shortName: '互译',
      category: 'translate',
      instruction:
        '请自动识别以下文本的主要语言：若主体为中文，请翻译为自然地道、专业流畅的英文；若主体为英文或其他外文，请翻译为信达雅、符合中文表达习惯的简体中文。保留专有名词、数字及原有段落换行结构，直接输出译文，不要附加解释。'
    },
    {
      id: 'zh2en',
      name: '中译英',
      shortName: '译英',
      category: 'translate',
      instruction:
        '请将以下中文文本翻译为自然地道、清晰专业的英文，准确传达原意，保留专有名词、数字及原有段落换行结构，直接输出英文译文，不要附加解释。'
    },
    {
      id: 'en2zh',
      name: '英译中',
      shortName: '译中',
      category: 'translate',
      instruction:
        '请将以下外文文本翻译为自然流畅、准确易懂的简体中文，避免生硬翻译腔，保留必要专业术语及原有段落换行结构，直接输出中文译文，不要附加解释。'
    }
  ];

  const PROVIDER_TEMPLATES = [
    {
      name: 'DeepSeek',
      apiUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat'
    },
    {
      name: '商汤日日新 (SenseNova)',
      apiUrl: 'https://token.sensenova.cn/v1',
      model: 'sensenova-6.8-flash-lite'
    },
    {
      name: '通义千问 (DashScope)',
      apiUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      model: 'qwen-plus'
    },
    {
      name: 'OpenAI',
      apiUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini'
    },
    {
      name: 'Kimi (Moonshot)',
      apiUrl: 'https://api.moonshot.cn/v1',
      model: 'moonshot-v1-8k'
    },
    {
      name: '智谱 GLM',
      apiUrl: 'https://open.bigmodel.cn/api/paas/v4',
      model: 'glm-4-flash'
    },
    {
      name: '本地 Ollama',
      apiUrl: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:7b'
    }
  ];

  function isTranslateMode(modeId, presets) {
    if (modeId === 'translate' || modeId === 'zh2en' || modeId === 'en2zh') return true;
    const found = findPreset(presets, modeId);
    return Boolean(found && found.category === 'translate');
  }

  function findPreset(presets, id) {
    const list = Array.isArray(presets) && presets.length ? presets : FALLBACK_PRESETS;
    return list.find((p) => p.id === id) || list[0];
  }

  const exported = {
    FALLBACK_PRESETS,
    PROVIDER_TEMPLATES,
    isTranslateMode,
    findPreset
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    global.WpsAiPrompts = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
