import type { SilanModelMessage } from "@t3tools/contracts";

export const SILAN_VAGUE_INTENT_GUIDANCE =
  'Turn vague dissatisfaction into recognition, not description. If noteReference, steeringNotes, or attachedTextSnapshots are present, call readNote or inspectMaterial to read the full text before diagnosing; never judge from an excerpt alone. Do not ask open-ended questions ("What feels off?") or rewrite the original draft unless asked. Name 2-3 concrete, plain-language guesses grounded in the text, then show 2-3 short samples that differ on one key dimension as one CompareTable card (see inlineUiGuidance), each option with a preferenceSummary that states the taste as a reusable rule (skip saveMemory until they pick). For a client\'s vague feedback, give client-ready samples plus one short ready-to-forward message. Once they pick a direction from a comparison, call saveMemory with an exact quote from this turn, using scope: "space" in a Space (never global; normal scope otherwise), unless their pick says it was already saved to the Space; do not edit the draft unless asked.';

const VAGUE_DISSATISFACTION_PATTERNS: ReadonlyArray<RegExp> = [
  /(?:感觉|觉得)(?:总|老|一直|还是)?(?:有[点些]|不太|有点儿|哪里|哪儿)?(?:不对(?:劲)?|怪怪的)/u,
  /(?:总|老|一直|还是)?觉得(?:哪里|哪儿)?(?:不对(?:劲)?|别扭|怪怪的)/u,
  /(?:说不上来|说不出(?:为什么|来|原因|哪里|哪儿|所以然)|讲不出(?:为什么|来|原因)|说不清(?:楚)?(?:为什么|哪里|哪儿|原因|怎么改))/u,
  /(?:总)?差(?:一点|了点|点|些)意思/u,
  /(?:哪里|哪儿|读着|看着|听着|念着|写得|有点|挺|太)别扭/u,
  /不太对劲|有点不对劲/u,
  /(?:味道|调子|调性|语气|感觉)不对/u,
  /(?:读着|看着|读起来|念着)不顺|不太顺眼|不顺眼/u,
  /\bfeels?\s+(?:a\s+bit\s+|a\s+little\s+|kind\s+of\s+|kinda\s+|sort\s+of\s+|slightly\s+|just\s+)?off\b/i,
  /\bsomething(?:'s|\s+is)?\s+(?:a\s+bit\s+|a\s+little\s+)?off\b/i,
  /\bcan(?:'t|not)\s+(?:quite\s+)?put\s+(?:my|their|our|his|her)\s+finger\s+on\b/i,
  /\bcan(?:'t|not)\s+(?:really\s+|quite\s+)?(?:say|explain|tell|pinpoint)\s+why\b/i,
  /\bdoesn(?:'t|t)\s+(?:quite\s+)?feel\s+right\b/i,
  /\bnot\s+quite\s+right\b/i,
  /\bhard\s+to\s+(?:say|explain|describe)\s+(?:why|what(?:'s|\s+is)\s+(?:off|wrong))\b/i,
];

const CONTRAST_SAMPLE_REQUEST_PATTERNS: ReadonlyArray<RegExp> = [
  /(?:先)?(?:给|出|来|写|做)(?:我|咱们)?(?:两|2|几)(?:个|版|段|套)[^。！？\n]{0,20}(?:对比|小样|对照)/u,
  /(?:对比|对照)(?:一下)?(?:两|2)(?:个|版|段|套)?(?:小样|版本|开头|方向|方案)/u,
  /对比小样/u,
  /(?:先)?(?:别|不要|先不)(?:直接)?改(?:动)?原稿[^。！？\n]{0,16}(?:对比|小样|版本|方向|选|挑)/u,
  /(?:对比|小样)[^。！？\n]{0,24}(?:先)?(?:别|不要|先不)(?:直接)?改(?:动)?原稿/u,
  /\b(?:two|2|a\s+couple\s+of)\s+(?:short\s+)?(?:contrast(?:ing)?|comparison)\s+(?:samples?|options?|versions?|variants?|openings?|drafts?)\b/i,
  /\b(?:compare|contrast)\s+(?:two|2)\s+(?:short\s+)?(?:samples?|options?|versions?|variants?|openings?|directions?)\b/i,
  /\b(?:don'?t|do\s+not)\s+(?:rewrite|edit|touch|change)\s+the\s+(?:original|draft)(?:\s+yet)?[^.\n]{0,30}\b(?:compare|contrast|samples?|options?|variants?)\b/i,
];

const ASSISTANT_PAIRED_LABEL_CHECKS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [
    /(?:版本|小样|方案|选项|方向|开头|风格|稿)\s*[AＡ]/iu,
    /(?:版本|小样|方案|选项|方向|开头|风格|稿)\s*[BＢ]/iu,
  ],
  [
    /(?:版本|小样|方案|选项|方向|开头|风格|版)\s*[1一①]/u,
    /(?:版本|小样|方案|选项|方向|开头|风格|版)\s*[2二②]/u,
  ],
  [
    /(?:^|\n)\s*(?:[#>*\-•]\s*|\*\*|【)?[AＡ](?:[:：.、)）】*]|(?:\s*[（(—–-])|\s+[\u4e00-\u9fff])/u,
    /(?:^|\n)\s*(?:[#>*\-•]\s*|\*\*|【)?[BＢ](?:[:：.、)）】*]|(?:\s*[（(—–-])|\s+[\u4e00-\u9fff])/u,
  ],
  [
    /\b(?:option|version|sample|variant|draft|direction|opening|style)\s*(?:a|1)\b/i,
    /\b(?:option|version|sample|variant|draft|direction|opening|style)\s*(?:b|2)\b/i,
  ],
];

const ASSISTANT_CONTRAST_CUE =
  /对比|小样|两(?:个|版|种|套)(?:开头|方向|版本|风格|写法|语气|小样)|哪个更|哪一(?:个|版|种)|哪版更|更接近|更顺眼|对味|\b(?:comparison|contrast(?:ing)?|which\s+(?:one|version|option|direction|opening|tone)|closer\s+to\s+what\s+you|two\s+(?:short\s+)?(?:samples?|versions?|options?|variants?|openings?|directions?))\b/i;

const ASSISTANT_TWO_ITEMS_CHECKS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/(?:^|\n)\s*(?:1[.、)）]|一、|①)/u, /(?:^|\n)\s*(?:2[.、)）]|二、|②)/u],
  [/第一(?:个|版|种)/u, /第二(?:个|版|种)/u],
  [
    /(?:^|\n)\s*(?:[#>*\-•]\s*)?\*\*[^*\n]{2,24}\*\*[\s\S]+?\n\s*(?:[#>*\-•]\s*)?\*\*[^*\n]{2,24}\*\*/u,
    /./u,
  ],
  [/(?:^|\n)#{1,4}\s+[^\n]+[\s\S]+?\n#{1,4}\s+[^\n]+/u, /./u],
];

const CONTRAST_PICK_PATTERNS: ReadonlyArray<RegExp> = [
  /(?:选|用|要|按|照|走|偏|偏向|倾向|喜欢|觉得|就|还是)\s*(?:版本|小样|方案|选项|方向|开头)?\s*[A-Ca-cＡ-Ｃ](?:$|[\s，。！？、,!.?：:；;更顺对好行靠接近那个版吧])/u,
  /(?:版本|小样|方案|选项|方向|开头)\s*[A-Ca-cＡ-Ｃ]\s*(?:更)?(?:对|对了|好|顺|顺眼|顺口|行|不错|可以|挺好|接近|合适|就是|要|靠谱|对味)/u,
  /^\s*(?:版本|小样|方案|选项|方向|开头)?\s*[A-Ca-cＡ-Ｃ]\s*(?:吧|对|对了|好|顺|顺眼|更顺|更好|更接近|更对|可以|不错|行|！|!|。)?\s*$/u,
  /(?:第[一二三123](?:个|版|种|套|段|条)?|(?:版本|小样|方案|选项|方向|开头|版)\s*[一二三123]|前者|后者|前一个|后一个)\s*(?:更)?(?:对|对了|好|顺|顺眼|顺口|行|不错|可以|挺好|接近|合适|吧|就是|靠谱|对味)/u,
  /(?:选|用|要|按|照|走|偏向|倾向|喜欢|就用|就按|就选|还是)\s*(?:第[一二三123](?:个|版|种|套|方向|版本)?|(?:版本|小样|方案|选项|方向|开头|版)\s*[一二三123]|前者|后者|前一个|后一个)/u,
  /按第[一二三123](?:个|版|种)?(?:方向|路子|风格|版本|来|走)/u,
  /(?:就用|就选|就按|偏向|倾向|喜欢|就要|选|用)\s*[^，。！？\n]{1,14}(?:那个|那版|那一版|这个方向|那个方向)/u,
  /(?:那个|那版|那一版)\s*(?:更)?(?:顺眼|顺口|对|对了|对味|接近|好|合适)/u,
  /(?:就|都)按(?:这个|那个|这版|那版|这种|那种)(?:路子|方向|风格|感觉|语气|来|走)/u,
  /\b(?:go\s+with|pick|choose|prefer|like|use|let'?s\s+(?:go\s+with|use|do|take)|i'?ll\s+(?:go\s+with|take|pick)|leaning\s+(?:toward|towards))\s+(?:(?:option|version|sample|variant|direction|opening|draft)\s+[abc12]|(?:the\s+)?(?:first|second|former|latter)(?:\s+(?:one|option|version|sample|direction|opening))?|[b12])\b/i,
  /\b(?:go\s+with|pick|choose|prefer|let'?s\s+(?:go\s+with|take)|i'?ll\s+(?:go\s+with|take|pick)|leaning\s+(?:toward|towards))\s+(?:A\b|a(?=\s*(?:$|[,.!?;:—–-]|instead|please|for\s+this|works|feels|looks|sounds)))/,
  /\b(?:option|version|sample|variant|direction|opening|draft)\s*[abc12]\s+(?:works|feels|is|looks|sounds|hits|fits|wins)\b/i,
  /\b(?:the\s+)?(?:first|second|former|latter)\s+(?:one|option|version|sample|direction|opening)\s+(?:works|feels|is|looks|sounds|hits|fits|wins)\b/i,
  /^\s*(?:option\s+)?(?:[ab12]|first|second)\s*[!.]?\s*$/i,
  /\b[AB]\s+(?:works|feels\s+(?:right|better|closer)|is\s+(?:better|closer|right))\b/,
];

/** The user is unhappy without saying why, or asks for contrast samples (D6). */
export function isVagueIntentRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    VAGUE_DISSATISFACTION_PATTERNS.some((pattern) => pattern.test(trimmed)) ||
    CONTRAST_SAMPLE_REQUEST_PATTERNS.some((pattern) => pattern.test(trimmed))
  );
}

function assistantOfferedContrastOptions(text: string | undefined): boolean {
  const trimmed = text?.trim();
  if (!trimmed) return false;
  if (/\bCompareTable\s*\(/u.test(trimmed)) return true;
  if (
    ASSISTANT_PAIRED_LABEL_CHECKS.some(
      ([first, second]) => first.test(trimmed) && second.test(trimmed),
    )
  ) {
    return true;
  }
  return (
    ASSISTANT_CONTRAST_CUE.test(trimmed) &&
    ASSISTANT_TWO_ITEMS_CHECKS.some(
      ([first, second]) => first.test(trimmed) && second.test(trimmed),
    )
  );
}

function matchesContrastPick(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return CONTRAST_PICK_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function latestRecentAssistantText(
  recent: ReadonlyArray<{ readonly ordinal: number; readonly text: string | null }> | undefined,
): string | undefined {
  if (!recent?.length) return undefined;
  let latest: { readonly ordinal: number; readonly text: string | null } | undefined;
  for (const turn of recent) {
    if (latest === undefined || turn.ordinal > latest.ordinal) {
      latest = turn;
    }
  }
  const text = latest?.text?.trim();
  return text ? text : undefined;
}

export function shouldInjectVagueIntentGuidance(options: {
  readonly input: string;
  readonly recent?: ReadonlyArray<{ readonly ordinal: number; readonly text: string | null }>;
  readonly exchange?: ReadonlyArray<SilanModelMessage>;
}): boolean {
  let activeUser = options.input;
  let priorAssistant = latestRecentAssistantText(options.recent);
  let lastSeenAssistant = priorAssistant;
  for (const message of options.exchange ?? []) {
    if (message.role === "assistant" && message.content && message.content.trim().length > 0) {
      lastSeenAssistant = message.content;
      continue;
    }
    if (message.role === "user" && message.content.trim().length > 0) {
      activeUser = message.content;
      priorAssistant = lastSeenAssistant;
    }
  }
  return (
    isVagueIntentRequest(activeUser) ||
    (assistantOfferedContrastOptions(priorAssistant) && matchesContrastPick(activeUser))
  );
}
