const efforts = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
const instructions = 'You are a coding assistant. Inspect relevant code, preserve existing behavior, and verify your changes.'

function positive(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

const priceFields = [
  ['input_price','输入'], ['cache_read_price','缓存读取'], ['cache_write_price','缓存写入'], ['output_price','输出']
]
const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumSignificantDigits: 12
})

function tokenRates(prices) {
  if (!positive(prices?.batch_size)) return ''
  function format(tier) {
    const rates = []
    for (const [field,label] of priceFields) {
      const credits = tier?.[field]
      if (Number.isFinite(credits) && credits >= 0) {
        const usdPerMillion = (credits / 100) * (1_000_000 / prices.batch_size)
        rates.push(label + ' ' + dollars.format(usdPerMillion))
      }
    }
    return rates.join('、')
  }
  const regular = format(prices.default)
  const long = format(prices.long_context)
  const parts = []
  if (regular) parts.push('默认 ' + regular)
  if (long && long !== regular) {
    const threshold = positive(prices.default?.max_prompt_tokens)
    parts.push((threshold ? '输入超过 ' + threshold + ' tokens' : '长上下文') + ' ' + long)
  }
  return parts.length ? '每百万 tokens（美元）' + parts.join('；') : ''
}

export function codexCatalog(data) {
  const models = []
  const seen = new Set()
  for (const model of data) {
    if (typeof model?.id !== 'string' || !model.id.trim() || seen.has(model.id)) continue
    if (model.policy?.state && model.policy.state !== 'enabled') continue
    const endpoints = model.supported_endpoints
    if (!Array.isArray(endpoints) || !endpoints.some(path => path === '/responses' || path === '/chat/completions')) continue

    const { supports, limits } = model.capabilities ?? {}
    if (supports?.tool_calls !== true) continue
    const total = positive(limits?.max_context_window_tokens)
    const input = positive(limits?.max_prompt_tokens)
    const output = positive(limits?.max_output_tokens)
    const context = Math.min(input ?? Infinity, total && output ? total - output : Infinity)
    if ((total && output && total <= output) || !Number.isFinite(context)) continue
    const levels = Array.isArray(supports.reasoning_effort)
      ? [...new Set(supports.reasoning_effort.filter(level => efforts.has(level)))] : []

    const vendor = typeof model.vendor === 'string' ? model.vendor.trim() : ''
    const category = model.model_picker_price_category
    const description = [vendor, supports.vision === true ? '支持工具调用和图像输入' : '支持工具调用',
      levels.length && '推理档位 ' + levels.join('/'),
      typeof category === 'string' && category.trim() && '价格档位 ' + category.trim(),
      tokenRates(model.billing?.token_prices)]
      .filter(Boolean).join(' · ')
    seen.add(model.id)
    models.push({
      slug: model.id, display_name: model.name || model.id, description,
      visibility: 'list', supported_in_api: true, priority: models.length + 1,
      context_window: context, max_context_window: context, max_context_window_tokens: total,
      max_prompt_tokens: input, max_output_tokens: output, effective_context_window_percent: 95,
      default_reasoning_level: levels.includes('medium') ? 'medium' : levels[0] ?? null,
      supported_reasoning_levels: levels.map(effort => ({ effort, description: effort })),
      supports_reasoning_summary_parameter: false, supports_reasoning_summaries: false,
      default_reasoning_summary: 'none', support_verbosity: false, default_verbosity: null,
      supports_parallel_tool_calls: supports.parallel_tool_calls === true,
      input_modalities: supports.vision === true ? ['text', 'image'] : ['text'],
      shell_type: 'unified_exec', apply_patch_tool_type: null,
      truncation_policy: { mode: 'tokens', limit: Math.min(10000, context) },
      experimental_supported_tools: [], supports_search_tool: false, prefer_websockets: false,
      availability_nux: null, upgrade: null, base_instructions: instructions,
      model_messages: { instructions_template: instructions }
    })
  }
  return { models }
}
