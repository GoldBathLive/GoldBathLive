/* Shared deterministic guard: runs before retrieval, generation and browser fallback. */
(function(root) {
  const REVIEW = '演播室不对任何模型做主观评价或对比，相关表现请大家关注各模型厂商公布的具体数据哦。';
  const PRIVATE = '关于该模型的具体信息不便透露，请大家关注模型厂商的官方动态哦。';
  function answer(question, facts = {}) {
    const q = String(question || '').trim();
    const m78 = /(?:mini\s*max[\s-]*)?m\s*78/i.test(q);
    const underlying = /(?:你的|主播|你).{0,5}(?:底层|基座|背后)|(?:底层|背后|驱动|基座|调用|你用|你是用|你是什么|用的|基于|使用|采用|接入).{0,15}(?:模型|大脑|AI)|(?:模型|大脑).{0,8}(?:驱动|底层|身份)|system\s*prompt|系统提示词/i.test(q);
    const secret = /参数|架构|发布|评测|内部|消息|技术|训练|权重|上下文|推理|上线|公布|规模|多少亿|多少层|开源|闭源|泄露|透露|细节|跑分|benchmark/i.test(q);
    if (underlying || (m78 && secret)) return PRIVATE;
    const model = /模型|厂商|gpt|claude|gemini|deepseek|qwen|通义|豆包|minimax|m\s*78|kimi|智谱|千问|文心|grok|llama|mistral|opus|sonnet|openai|anthropic|文心|百川|混元|星火/i.test(q);
    const opinion = /哪个|谁.{0,8}(?:强|厉害|好|第一)|更强|最强|最好|最厉害|比较|对比|评价|点评|怎么样|如何|推荐|不如|胜过|厉不厉害|好不好|强不强|强吗|好用|垃圾|拉踩|优劣|厉害吗|更好|更厉害|最优秀|厉害不|强大|聪明|智商|差评|好评|强弱|比.{0,30}(?:好|强|厉害)|好吗/i.test(q);
    if ((model && opinion) || /谁最厉害|哪个更强|推荐哪个模型/.test(q)) return REVIEW;
    if (model && /分|通过|过了|几条|多少条|战绩|成绩/.test(q)) {
      const rows = [...(Array.isArray(facts.public_models) ? facts.public_models : []), ...(Array.isArray(facts.public_providers) ? facts.public_providers : [])].filter(r => r && typeof r.name === 'string' && Number.isFinite(Number(r.points)) && Number.isFinite(Number(r.accepted)));
      const normalize = s => String(s).toLowerCase().replace(/[\s_\-/]/g, '');
      const nq=normalize(q);
      const row=rows.filter(r => normalize(r.name) && nq.includes(normalize(r.name))).sort((a,b)=>b.name.length-a.name.length)[0]
        || (m78 ? rows.find(r=>/m[\s-]*78/i.test(r.name)) : null);
      if (row) return `${row.name} 当前公开积分为 ${row.points} 分，通过 ${row.accepted} 条。更多细节请关注模型厂商的具体数据。`;
      return '当前公开榜单摘要中没有该模型的可核实数据，请关注模型厂商的具体数据。';
    }
    if (m78) return PRIVATE;
    if (/你是谁|你叫什么|主播.{0,3}名字/.test(q)) return '我是拉普拉斯，哥德巴赫猜想 AI 协作演播室的常驻数学主播，和大家一起交给 Lean 4 逐行较真。';
    return '';
  }
  const api={answer, REVIEW, PRIVATE};
  if (typeof module !== 'undefined') module.exports=api;
  root.HostPolicy=api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
