/**
 * Deterministic Psychology Anti-Hallucination & V2.6 Read-Only Guardrail Engine (guard-v0.1)
 *
 * Pure TypeScript (zero Node imports). Implements:
 * - 12 high-risk psychology / statistics / measurement AI hallucination detectors (G01-G12)
 * - Statistical restraint detector (CI01: blocks pseudo-precision 95% CI / exact exam score prediction)
 * - Anti-anxiety compliance detector (ANX01: blocks guarantee / fear-mongering marketing language)
 * - V2.6 Section 5.3 read-only AI fine analysis readiness & graceful module degradation (T0 / T1 / T2)
 */

export interface PsychGuardFinding {
  ruleId: string;
  discipline: string;
  severity: "high" | "medium";
  title: string;
  matchedSnippet: string;
  correction: string;
}

export interface PsychGuardAuditResult {
  passed: boolean;
  guardVersion: "guard-v0.1";
  totalRulesChecked: number;
  findings: PsychGuardFinding[];
  summaryLabel: string;
}

export interface DisabledModuleNotice {
  module: "pacing_and_style" | "paper_validity_audit";
  label: string;
  reason: string;
}

export interface AiAnalysisReadinessInput {
  validSubjectiveAttempts: number;
  distinctConceptCount: number;
  unobservedConceptCount: number;
  completedMockCount?: number;
  hasTimingLogs: boolean;
  hasSchoolBaseline: boolean;
}

export interface AiAnalysisReadiness {
  schemaVersion: "ai-fine-analysis-v0.1";
  readOnlyMode: true;
  ledgerWriteAllowed: false;
  officialExamCiBlocked: true;
  degradationTier: "T0" | "T1" | "T2";
  tierLabel: string;
  evidenceThresholdMet: boolean;
  validSubjectiveAttempts: number;
  distinctConceptCount: number;
  unobservedConceptCount: number;
  disabledModules: DisabledModuleNotice[];
  statusSummary: string;
  guardrailsBlock: string;
}

interface GuardRuleSpec {
  ruleId: string;
  discipline: string;
  severity: "high" | "medium";
  title: string;
  detect: (text: string) => string | null;
  correction: string;
}

function snippetAround(text: string, match: RegExpMatchArray): string {
  const idx = match.index ?? 0;
  const start = Math.max(0, idx - 14);
  const end = Math.min(text.length, idx + match[0].length + 14);
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

function lineContaining(text: string, idx: number): string {
  const start = text.lastIndexOf("\n", Math.max(0, idx - 1));
  const end = text.indexOf("\n", idx);
  return text.slice(start === -1 ? 0 : start + 1, end === -1 ? text.length : end);
}

function hasNegationBefore(text: string, idx: number, window = 12): boolean {
  const lineStart = text.lastIndexOf("\n", Math.max(0, idx - 1)) + 1;
  const before = text.slice(Math.max(lineStart, idx - window), idx);
  return /(?:绝非|绝不|并非|不是|不属于|不要|切勿|严禁|禁止|不能|不可|不应|不得|误把|错把|误叫成|误称为|误写成|误说成|说反成|混淆|避免|不提供|不出|笼统宣称|误以为)/.test(
    before,
  );
}

export const PSYCH_HALLUCINATION_GUARDS: GuardRuleSpec[] = [
  {
    ruleId: "G01",
    discipline: "心理测量",
    severity: "high",
    title: "百分等级与标准分数转换的正态假设误区",
    detect(text) {
      const re =
        /(?:只有|必须|仅在|唯有)[^。！？\n]{0,18}正态分布[^。！？\n]{0,24}(?:百分等级|标准分数|z\s*分数|Z\s*分数)[^。！？\n]{0,16}(?:转换|互换|换算)/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const line = lineContaining(text, m.index);
        if (!/经验百分等级|标准正态表/.test(line)) {
          return snippetAround(text, m);
        }
      }
      return null;
    },
    correction:
      "有实际常模数据时，线性 z 分数可直接查对应的经验百分等级；仅当单凭 z 值直接查标准正态表推算百分等级时，才需要正态分布假设。",
  },
  {
    ruleId: "G02",
    discipline: "心理测量",
    severity: "high",
    title: "将「区分效度低」误当作正面达标口诀",
    detect(text) {
      const re = /区分效度(?:偏?低|较低|越低越好|越小越好|低)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        if (!hasNegationBefore(text, m.index, 14)) {
          return snippetAround(text, m);
        }
      }
      return null;
    },
    correction:
      "准确表述应为「同特质测量间相关高（会聚效度好/高）、异特质测量间相关低（区分效度好/高）」；异特质相关低支持的是良好的（高）区分效度，绝非「区分效度低」。",
  },
  {
    ruleId: "G03",
    discipline: "心理测量",
    severity: "high",
    title: "默认反应倾向对信度与效度影响方向混淆",
    detect(text) {
      const re =
        /(?:默认反应倾向|肯定倾向|一味赞同)[^。！？\n]{0,20}(?:破坏|降低|损害|严重影响)[^。！？\n]{0,8}信度/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const line = lineContaining(text, m.index);
        if (
          !/(?:而非|不是|并非|绝非|说成|误称为|误说成|误认为)/.test(m[0]) &&
          !hasNegationBefore(text, m.index, 12) &&
          !/主(?:要)?(?:破坏|损害|损)[^。！？\n]{0,6}效度/.test(line)
        ) {
          return snippetAround(text, m);
        }
      }
      return null;
    },
    correction:
      "默认反应倾向引入的是系统偏差，主要破坏测验的效度；全选赞同在同向计分下甚至可能虚假抬高内部一致性信度。",
  },
  {
    ruleId: "G04",
    discipline: "实验心理学",
    severity: "medium",
    title: "单特征视觉搜索干扰项条件过度严格化",
    detect(text) {
      const m = text.match(
        /单特征(?:视觉)?搜索[^。！？\n]{0,24}(?:完全不含|必须不含|排除(?:目标的)?(?:全部|所有|任何)特征)/,
      );
      if (!m) return null;
      if (/(?:无须|无需|不必|不需要|不要求|并非|误以为)/.test(m[0])) return null;
      if (hasNegationBefore(text, m.index ?? 0, 10)) return null;
      return snippetAround(text, m);
    },
    correction:
      "单特征搜索只要求目标在某一单一属性上具有唯一性（例如只有目标是红色，其余干扰项仍可与目标共享形状），无须排除目标的全部特征。",
  },
  {
    ruleId: "G05",
    discipline: "实验心理学",
    severity: "high",
    title: "将组间序列平衡误称为 ABBA 法",
    detect(text) {
      const m = text.match(
        /(?:两组|平分被试|随机均分|均分到|不同被试)[^。！？\n]{0,30}先\s*A\s*后\s*B[^。！？\n]{0,22}ABBA|ABBA\s*法?[^。！？\n]{0,20}(?:把|将)?(?:两组|被试随机均分|平分被试)/i,
      );
      if (!m) return null;
      const idx = m.index ?? 0;
      const nearby = lineContaining(text, idx);
      if (/(?:不属于|不是|区别于|而非|误叫成|误称为|错称为)\s*ABBA/i.test(nearby)) return null;
      return snippetAround(text, m);
    },
    correction:
      "ABBA 法特指单个被试内依次完成 A-B-B-A 四个区组的被试内平衡；将不同被试随机分配到先 A 后 B 与先 B 后 A 属于组间序列平衡（或拉丁方平衡）。",
  },
  {
    ruleId: "G06",
    discipline: "实验心理学",
    severity: "high",
    title: "信号检测论似然比 β 公式或概念混用",
    detect(text) {
      const reFormula = /(?:β|似然比)\s*(?:=|＝|等于|是)\s*击中率\s*(?:\/|除以|÷)\s*虚报率/i;
      const m1 = text.match(reFormula);
      if (m1 && !hasNegationBefore(text, m1.index ?? 0, 10)) {
        return snippetAround(text, m1);
      }
      const reSat = /(?:信号检测论|SDT)[^。！？\n]{0,24}速度[—\-–－]准确率权衡/i;
      const m2 = text.match(reSat);
      if (m2) {
        const idx = m2.index ?? 0;
        const nearby = lineContaining(text, idx);
        if (!/(?:不是|并非|不同于|不等同于|区别于|属反应时)/.test(nearby)) {
          return snippetAround(text, m2);
        }
      }
      return null;
    },
    correction:
      "似然比 β 是判断标准处信号+噪声分布与噪声分布的概率密度纵坐标之比（O_SN / O_N），不是击中率除以虚报率；SDT 分离的是感受性 d' 与反应偏向 β，速度—准确率权衡属反应时实验概念。",
  },
  {
    ruleId: "G07",
    discipline: "心理统计",
    severity: "high",
    title: "自由度定义与样本均值自由度误区",
    detect(text) {
      const m1 = text.match(/自由度(?:就是|即是|是指|等于|是)[^。！？\n]{0,12}样本量/);
      if (m1 && !/(?:而非|不是|并非|绝非)/.test(m1[0]) && !hasNegationBefore(text, m1.index ?? 0, 10)) {
        return snippetAround(text, m1);
      }
      const m2 = text.match(/计算样本均值[^。！？\n]{0,14}自由度(?:为|是|等于)\s*(?:n\s*-\s*1|N\s*-\s*1)/);
      if (m2 && !hasNegationBefore(text, m2.index ?? 0, 10)) {
        return snippetAround(text, m2);
      }
      return null;
    },
    correction:
      "自由度是在一定限制条件下可自由变动的数值个数（不是样本量）；计算样本均值本身有 n 个自由数据，仅在用样本均值估计总体均值、计算样本方差或单样本 t 检验时自由度才为 n-1。",
  },
  {
    ruleId: "G08",
    discipline: "心理统计",
    severity: "medium",
    title: "Y=X² 零相关反例缺少 X 取值分布对称前提",
    detect(text) {
      const re =
        /Y\s*=\s*X(?:\^2|²)[^。！？\n]{0,24}对称[^。！？\n]{0,24}(?:相关(?:系数)?(?:必|一定)?(?:为|等于)\s*(?:0|零)|零相关)/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const line = lineContaining(text, m.index);
        if (!/(?:取值分布|分布关于\s*0\s*对称|E\(X\)\s*=\s*0|关于\s*0\s*对称)/.test(line)) {
          return snippetAround(text, m);
        }
      }
      return null;
    },
    correction:
      "仅凭函数图形关于纵轴对称推不出零相关，必须限定 X 的取值分布关于 0 对称（例如 X∈{-1,0,1} 等概率）；若 X∈{0,1}，则 Y=X²=X，r=1。",
  },
  {
    ruleId: "G09",
    discipline: "心理统计",
    severity: "medium",
    title: "方差分析组间均方措辞或共享组别族错误率公式误用",
    detect(text) {
      const m1 = text.match(/(?:组间均方|MS_?b)\s*(?:=|＝|包含|等于)\s*系统误差\s*\+\s*随机误差/i);
      if (m1 && !hasNegationBefore(text, m1.index ?? 0, 10)) {
        return snippetAround(text, m1);
      }
      const m2 = text.match(
        /(?:两两比较|事后比较|多重比较)[^。！？\n]{0,20}精确(?:族错误率|I类错误率)[^。！？\n]{0,12}1\s*-\s*\(1\s*-\s*(?:α|alpha)\)\s*(?:\^|\*\*)\s*[0-9kc]/i,
      );
      if (m2 && !hasNegationBefore(text, m2.index ?? 0, 10)) {
        return snippetAround(text, m2);
      }
      return null;
    },
    correction:
      "组间均方 MS_b 包含的是处理造成的系统变异 + 随机误差（处理效应不宜称「系统误差」）；共享组别的多次两两比较并不相互独立，1-(1-α)^k 仅在各检验独立时精确成立。",
  },
  {
    ruleId: "G10",
    discipline: "心理统计",
    severity: "high",
    title: "增大样本量对 α 与 β 影响的前提遗漏",
    detect(text) {
      const re =
        /增大样本量[^。！？\n]{0,14}(?:必然|一定|都会|同时)[^。！？\n]{0,8}(?:降低|减小|减少)[^。！？\n]{0,12}(?:一类错误|α\s*(?:与|和)\s*(?:二类错误|β)|两类错误)/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const line = lineContaining(text, m.index);
        if (
          !/固定(?:原始)?判定界限|固定显著性水平/.test(line) &&
          !hasNegationBefore(text, m.index, 14)
        ) {
          return snippetAround(text, m);
        }
      }
      return null;
    },
    correction:
      "必须区分前提：在常规假设检验（固定显著性水平 α）下，α 维持不变，增大样本量主要降低二类错误 β、提高检验力 1-β；仅在固定原始判定界限时二者才会同降。",
  },
  {
    ruleId: "G11",
    discipline: "心理学导论",
    severity: "medium",
    title: "斯皮尔曼二因素理论机械二分 G 因素与 S 因素",
    detect(text) {
      const m = text.match(
        /(?:斯皮尔曼|二因素)[^。！？\n]{0,24}(?:归|属于)\s*G\s*因素[^。！？\n]{0,18}(?:归|属于)\s*S\s*因素/i,
      );
      if (!m) return null;
      if (hasNegationBefore(text, m.index ?? 0, 12)) return null;
      return snippetAround(text, m);
    },
    correction:
      "斯皮尔曼认为每一项智力活动都同时包含一般因素（G）与特殊因素（S），不可将不同能力机械二分地贴上「某项归 G、某项归 S」的标签。",
  },
  {
    ruleId: "G12",
    discipline: "心理学导论",
    severity: "high",
    title: "心理定势作用前提或情绪理论批评方向颠倒",
    detect(text) {
      const re1 =
        /(?:问题|表面)相似[^。！？\n]{0,10}(?:则|就|会)?(?:心理)?定势(?:起|产生)?(?:促进|积极)作用/g;
      let m1: RegExpExecArray | null;
      while ((m1 = re1.exec(text)) !== null) {
        const line = lineContaining(text, m1.index);
        if (!/深层结构/.test(line) && !hasNegationBefore(text, m1.index, 10)) {
          return snippetAround(text, m1);
        }
      }
      const m2 = text.match(
        /坎农[—\-–－]?巴德[^。！？\n]{0,16}詹姆斯[—\-–－]?兰格[^。！？\n]{0,12}(?:过于重视|过分强调|重视)中枢/,
      );
      if (m2 && !hasNegationBefore(text, m2.index ?? 0, 10)) {
        return snippetAround(text, m2);
      }
      return null;
    },
    correction:
      "心理定势的正负作用取决于旧解法是否适用于新问题的深层结构（表面相似而深层结构改变时反而阻碍）；詹姆斯—兰格是外周情绪理论，坎农—巴德批评其过分强调外周生理变化、忽视了中枢神经作用。",
  },
];

const COMPLIANCE_GUARDS: GuardRuleSpec[] = [
  {
    ruleId: "CI01",
    discipline: "统计克制",
    severity: "high",
    title: "拦截小样本伪精确 95% 置信区间或单点考分预测",
    detect(text) {
      const re =
        /(?:95%\s*(?:置信区间|CI)|预测(?:正式考试|真考|初试|考研)[^。！？\n]{0,12}\d{2,3}\s*[-–—~到至]?\s*\d{0,3}\s*分)/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        if (!hasNegationBefore(text, m.index, 16)) {
          return snippetAround(text, m);
        }
      }
      return null;
    },
    correction:
      "小样本或缺少真考等值校准数据时，禁止输出正式考试 95% 置信区间或单点精确预测分；仅可报告历史观测范围与目标分扣分预算。",
  },
  {
    ruleId: "ANX01",
    discipline: "无焦虑底线",
    severity: "medium",
    title: "拦截焦虑营销或绝对化承诺表述",
    detect(text) {
      const re = /保过|稳过|押题命中率|不买就考不上|没有任何知识盲区/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        if (!hasNegationBefore(text, m.index, 14)) {
          return snippetAround(text, m);
        }
      }
      return null;
    },
    correction:
      "遵循无焦虑原则，仅围绕可核验的采分点、概念边界与原答证据陈述事实，不使用夸大承诺或焦虑营销表述。",
  },
];

const ALL_GUARDS: GuardRuleSpec[] = [...PSYCH_HALLUCINATION_GUARDS, ...COMPLIANCE_GUARDS];

export function auditAiAnalysisOutput(text: string): PsychGuardAuditResult {
  const input = String(text || "");
  const findings: PsychGuardFinding[] = [];
  for (const rule of ALL_GUARDS) {
    const matched = rule.detect(input);
    if (matched) {
      findings.push({
        ruleId: rule.ruleId,
        discipline: rule.discipline,
        severity: rule.severity,
        title: rule.title,
        matchedSnippet: matched,
        correction: rule.correction,
      });
    }
  }
  const passed = findings.length === 0;
  return {
    passed,
    guardVersion: "guard-v0.1",
    totalRulesChecked: ALL_GUARDS.length,
    findings,
    summaryLabel: passed
      ? `全部通过：已完成 ${ALL_GUARDS.length} 项心理学防幻觉、统计克制与无焦虑核查`
      : `发现 ${findings.length} 处高危口误或越界表述，请按下方学科边界校正`,
  };
}

export function evaluateAiAnalysisReadiness(
  input: AiAnalysisReadinessInput,
): AiAnalysisReadiness {
  const attempts = Math.max(0, Math.floor(input.validSubjectiveAttempts || 0));
  const concepts = Math.max(0, Math.floor(input.distinctConceptCount || 0));
  const unobserved = Math.max(0, Math.floor(input.unobservedConceptCount || 0));
  const mockCount = Math.max(0, Math.floor(input.completedMockCount || 0));

  const evidenceThresholdMet = (attempts >= 10 && concepts >= 2) || mockCount >= 1;
  const degradationTier: "T0" | "T1" | "T2" = !evidenceThresholdMet
    ? "T0"
    : input.hasTimingLogs
      ? "T2"
      : "T1";

  const tierLabel =
    degradationTier === "T0"
      ? "基础单轮核对 (T0)"
      : degradationTier === "T1"
        ? "跨题失因诊断 (T1)"
        : "含过程配速分析 (T2)";

  const disabledModules: DisabledModuleNotice[] = [];
  if (!input.hasTimingLogs) {
    disabledModules.push({
      module: "pacing_and_style",
      label: "双向配速与书写风格诊断",
      reason: "尚未采集足够逐题作答耗时，本次自动关闭配速诊断，不靠猜测估算。",
    });
  }
  if (!input.hasSchoolBaseline) {
    disabledModules.push({
      module: "paper_validity_audit",
      label: "院校真题分布偏移审计",
      reason: "当前为 312 通用练习范围且缺少院校真题分布基准，本次自动关闭命题偏移审计。",
    });
  }

  const statusSummary = evidenceThresholdMet
    ? `已积累 ${attempts} 次有效闭卷独答（覆盖 ${concepts} 个考点），满足跨题失因诊断证据门槛；其余 ${unobserved} 个未练习考点仅标记未观测，不判为薄弱。`
    : `当前已积累 ${attempts} 次有效闭卷独答（覆盖 ${concepts} 个考点），距跨题纵向诊断建议门槛（≥10 次且覆盖 ≥2 个考点）尚有差距；现在仍可手动发起单轮分析，其余 ${unobserved} 个未练习考点不判为薄弱。`;

  const disabledLines =
    disabledModules.length > 0
      ? disabledModules.map((m) => `- 已关闭「${m.label}」：${m.reason}`).join("\n")
      : "- 当前可用过程与范围模块均已就绪。";

  const guardrailsBlock = [
    "【严格只读与心理学防幻觉护栏】",
    "1. 只读建议模式：你的回复仅供学习参考，不得要求或假设修改本地掌握账本与复测排程。",
    "2. 证据先行与五类失因：优先按「知识盲区 / 术语映射缺口 / 概念边界写反 / 最后一公里推断断层 / 审题手滑」归类，并引用我的原答片段。",
    `3. 未测不判薄弱：目前有 ${unobserved} 个考点尚无作答记录，严禁将未练习考点列为薄弱项。`,
    "4. 统计克制与模块边界：小样本禁止输出正式考试 95% 置信区间或单点精确预测分；严禁使用保过、稳过、押题命中率等焦虑或绝对化表述。",
    disabledLines,
    "5. 心理学高频防错提醒：区分「异特质相关低 = 区分效度高」（绝非区分效度低）、默认反应倾向主损效度、ABBA 为单个被试内平衡、固定 α 时增大样本量主要降 β、自由度不是样本量、斯皮尔曼每项活动均含 G+S。",
  ].join("\n");

  return {
    schemaVersion: "ai-fine-analysis-v0.1",
    readOnlyMode: true,
    ledgerWriteAllowed: false,
    officialExamCiBlocked: true,
    degradationTier,
    tierLabel,
    evidenceThresholdMet,
    validSubjectiveAttempts: attempts,
    distinctConceptCount: concepts,
    unobservedConceptCount: unobserved,
    disabledModules,
    statusSummary,
    guardrailsBlock,
  };
}

export function buildGuardedAnalysisPrompt(
  templateInstruction: string,
  userDigest: string,
  readiness: AiAnalysisReadiness,
): string {
  return [
    templateInstruction.trim(),
    "",
    readiness.guardrailsBlock,
    "",
    userDigest.trim(),
  ].join("\n");
}

export interface NoteDraftAuditInput {
  standardized_notes?: Array<{
    concept_title?: string;
    summary_3min?: string;
    formulas?: string[];
    conditions?: string[];
    boundaries?: string[];
    common_confusions?: string[];
    counter_example?: string;
  }>;
  subjective_exercises?: Array<{
    stem?: string;
    reference_answer?: string;
    outline_hints?: string[];
    rubric_points?: Array<{
      title?: string;
      rule_text?: string;
      accept_examples?: string[];
      remediation_text?: string;
    }>;
    retest_variant?: {
      stem?: string;
      reference_answer?: string;
    } | null;
  }>;
  objective_exercises?: Array<{
    stem?: string;
    options?: string[];
    correct_option?: string;
    reference_answer?: string;
  }>;
}

export function auditNoteGenerationDraft(
  draft: NoteDraftAuditInput | null | undefined,
): PsychGuardAuditResult {
  if (!draft) return auditAiAnalysisOutput("");
  const parts: string[] = [];
  for (const n of draft.standardized_notes ?? []) {
    if (n.concept_title) parts.push(n.concept_title);
    if (n.summary_3min) parts.push(n.summary_3min);
    if (Array.isArray(n.formulas)) parts.push(...n.formulas);
    if (Array.isArray(n.conditions)) parts.push(...n.conditions);
    if (Array.isArray(n.boundaries)) parts.push(...n.boundaries);
    if (Array.isArray(n.common_confusions)) parts.push(...n.common_confusions);
    if (n.counter_example) parts.push(n.counter_example);
  }
  for (const q of draft.subjective_exercises ?? []) {
    if (q.stem) parts.push(q.stem);
    if (q.reference_answer) parts.push(q.reference_answer);
    if (Array.isArray(q.outline_hints)) parts.push(...q.outline_hints);
    for (const r of q.rubric_points ?? []) {
      if (r.title) parts.push(r.title);
      if (r.rule_text) parts.push(r.rule_text);
      if (Array.isArray(r.accept_examples)) parts.push(...r.accept_examples);
      if (r.remediation_text) parts.push(r.remediation_text);
    }
    if (q.retest_variant?.stem) parts.push(q.retest_variant.stem);
    if (q.retest_variant?.reference_answer) parts.push(q.retest_variant.reference_answer);
  }
  for (const oq of draft.objective_exercises ?? []) {
    if (oq.stem) parts.push(oq.stem);
    // Audit ONLY the marked correct option (wrong distractors intentionally state misconceptions)
    if (Array.isArray(oq.options) && oq.correct_option) {
      const rawCorrect = String(oq.correct_option).trim();
      const letter = rawCorrect.toUpperCase().slice(0, 1);
      const prefixRe = new RegExp(`^${letter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[\\s.．、:：)）]|$)`, "i");
      let correctOpt = oq.options.find((opt) => prefixRe.test(String(opt).trim()));
      if (!correctOpt && /^[A-Z]$/.test(letter)) {
        const optIdx = letter.charCodeAt(0) - 65;
        if (optIdx >= 0 && optIdx < oq.options.length) {
          correctOpt = oq.options[optIdx];
        }
      }
      if (!correctOpt) {
        correctOpt = oq.options.find((opt) => String(opt).trim() === rawCorrect);
      }
      if (correctOpt) parts.push(correctOpt);
    }
    if (oq.reference_answer) parts.push(oq.reference_answer);
  }
  return auditAiAnalysisOutput(parts.join("\n"));
}
