import { BounceBox, Point, StageMarker } from '../types';
import { CharacterSlot } from './activeDetect';

export type GeminiThinkingLevel = 'low' | 'medium';
export type GeminiModelId = string;

export interface GeminiConfig {
  apiKey: string;
  model: GeminiModelId;
  thinkingLevel: GeminiThinkingLevel;
  autoRunOnUpload: boolean;
}

export const PRESET_GEMINI_MODELS: Array<{ id: string; label: string }> = [
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen（最準確・免費推薦）' },
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash Lite（極速備援）' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite' },
];

export interface GeminiAnalysisResult {
  activeSlot: CharacterSlot | null;
  activeCharacter: Point | null;
  markers: StageMarker[];
  notes?: string;
}

const GEMINI_CONFIG_KEY = 'ms_path_sim_gemini_config_v1';

export const DEFAULT_GEMINI_CONFIG: GeminiConfig = {
  apiKey: '',
  model: 'gemini-4-hydrogen',
  thinkingLevel: 'low',
  autoRunOnUpload: true,
};

export function loadGeminiConfig(): GeminiConfig {
  try {
    const raw = localStorage.getItem(GEMINI_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_GEMINI_CONFIG };
    const parsed = JSON.parse(raw) as Partial<GeminiConfig>;
    return {
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
      model:
        typeof parsed.model === 'string' && parsed.model.trim().length > 0
          ? parsed.model.trim()
          : 'gemini-4-hydrogen',
      thinkingLevel: parsed.thinkingLevel === 'medium' ? 'medium' : 'low',
      autoRunOnUpload:
        typeof parsed.autoRunOnUpload === 'boolean' ? parsed.autoRunOnUpload : true,
    };
  } catch {
    return { ...DEFAULT_GEMINI_CONFIG };
  }
}

/**
 * Calls Google's ListModels endpoint to verify the API key and discover exact
 * generateContent-capable Gemini models available to this key.
 */
export async function listAvailableGeminiModels(apiKeyRaw: string): Promise<string[]> {
  const apiKey = apiKeyRaw.trim();
  if (!apiKey) {
    throw new Error('請先輸入 API Key');
  }
  const res = await fetch(
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100',
    {
      method: 'GET',
      headers: {
        'x-goog-api-key': apiKey,
      },
    }
  );
  if (!res.ok) {
    let detail = '';
    try {
      const errJson = await res.json();
      detail = errJson?.error?.message ?? '';
    } catch {
      // ignore
    }
    throw new Error(`金鑰檢查失敗（HTTP ${res.status}）${detail ? `：${detail}` : ''}`);
  }
  const json = (await res.json()) as {
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
  };
  const names = (json.models ?? [])
    .filter(
      (m) =>
        typeof m.name === 'string' &&
        m.name.includes('gemini') &&
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent')
    )
    .map((m) => m.name!.replace(/^models\//, ''));
  return names;
}

export function saveGeminiConfig(cfg: GeminiConfig): void {
  try {
    localStorage.setItem(
      GEMINI_CONFIG_KEY,
      JSON.stringify({
        ...cfg,
        apiKey: cfg.apiKey.trim(),
      })
    );
  } catch {
    // Ignore storage errors in private browsing
  }
}

/**
 * Crops away black phone letterbox bars while keeping BOTH the full battle stage AND the
 * 4-character bottom portrait deck (so Gemini can see which portrait is popped up).
 * Returns base64 JPEG plus exact crop mapping back to full image coordinates.
 */
function prepareScreenshotForGemini(
  img: HTMLImageElement,
  box: BounceBox
): {
  base64: string;
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
} {
  const iw = img.naturalWidth;
  const ih = img.naturalHeight;
  const s = iw / 640;

  const cropX = 0;
  const cropW = iw;
  const cropY = Math.max(0, Math.round(box.top - 125 * s));
  // Include bottom 4-character deck (~200 internal px below hpBarY) so Gemini sees active popped-up portrait
  const cropBottom = Math.min(ih, Math.round(box.hpBarY + 210 * s));
  const cropH = Math.max(Math.round(iw * 0.9), cropBottom - cropY);

  const targetW = Math.min(768, cropW);
  const targetH = Math.round((cropH * targetW) / cropW);

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('無法建立影像畫布');
  }

  ctx.drawImage(img, cropX, cropY, cropW, cropH, 0, 0, targetW, targetH);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
  const base64 = dataUrl.split(',')[1] ?? '';

  return { base64, cropX, cropY, cropW, cropH };
}

const ANALYSIS_PROMPT = `You are an expert computer-vision analyzer for the mobile game Monster Strike (怪物彈珠), specifically the quest Cerebola / 黎絕「瑟雷波拉」(破ナル約束).

Analyze this cropped game screenshot and return exact coordinates using a normalized 0..1000 grid where (y=0, x=0) is top-left and (y=1000, x=1000) is bottom-right of THIS cropped image.

Identify these 5 elements carefully:
1. activeSlot (integer 1..4) and activeCharacter {y, x}:
   - Look at the 4 character portrait cards at the bottom below the green HP bar (left-to-right: 1, 2, 3, 4; ignore the 5th rightmost Guardian Beast card).
   - Exactly ONE of the 4 portrait cards is lifted slightly higher (popped up) than the other three — that is the currently active turn (1=1st, 2=2nd, 3=3rd, 4=4th).
   - Find that exact active character on the battle arena above the HP bar. Player characters have a red-with-white-outline label ("1st", "2nd", "3rd", or "4th") right above their head (unless tucked right under the top ENEMY HP bar, where it may be clipped and surrounded by a faint red active ring).
   - Watch out for duplicate characters (e.g. 1st and 3rd may be the exact same monster): use the "1st"/"2nd"/"3rd"/"4th" label and active red ring to pick the RIGHT one!
   - Return the CENTER of the character's circular body/face (slightly below the "1st/2nd/3rd/4th" text, NOT the text itself and NOT the bottom portrait!).

2. bombs (array of {y, x}):
   - Small tilted bright cyan/light-blue rectangular tiles with a vertical dark-blue center stripe on the battle arena floor (Stock Set Bomb / 保存安裝炸彈 pickups).
   - Do NOT include blue speed/deceleration arrows on the outer walls, blue character hair/wings, or anything below the HP bar.

3. switches (array of {y, x}):
   - Square floor switch buttons glowing BRIGHT RED (active detonation switches).
   - Do NOT include grey/silver inactive switches or red enemies.

4. targets (array of {y, x}):
   - Primary enemy/boss weak points (glowing yellow/orange triangle/star weak-point markers) or the center of the main boss / mid-boss / high-priority enemies on the arena.
   - Return 1 to 3 highest-priority targets (prefer the boss weak point or boss center first). Do NOT include the 4 player characters or yellow circular deceleration floor pads!

5. sensors (array of {y, x}):
   - Weak-point toggle sensor emitters / laser nodes if present on the arena. Return [] if none are visible.`;

interface RawPoint {
  x?: number;
  y?: number;
}

interface RawGeminiPayload {
  activeSlot?: number;
  activeCharacter?: RawPoint;
  bombs?: RawPoint[];
  switches?: RawPoint[];
  targets?: RawPoint[];
  sensors?: RawPoint[];
}

export async function analyzeStageWithGemini(
  img: HTMLImageElement,
  box: BounceBox,
  config: GeminiConfig
): Promise<GeminiAnalysisResult> {
  const apiKey = config.apiKey.trim();
  if (!apiKey) {
    throw new Error('請先於「AI 設定」輸入免費的 Gemini API Key');
  }

  const { base64, cropX, cropY, cropW, cropH } = prepareScreenshotForGemini(img, box);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    config.model
  )}:generateContent`;

  const pointSchema = {
    type: 'OBJECT',
    properties: {
      y: { type: 'NUMBER' },
      x: { type: 'NUMBER' },
    },
    required: ['y', 'x'],
  };

  const generationConfig: Record<string, unknown> = {
    responseMimeType: 'application/json',
    responseSchema: {
      type: 'OBJECT',
      properties: {
        activeSlot: { type: 'INTEGER' },
        activeCharacter: pointSchema,
        bombs: { type: 'ARRAY', items: pointSchema },
        switches: { type: 'ARRAY', items: pointSchema },
        targets: { type: 'ARRAY', items: pointSchema },
        sensors: { type: 'ARRAY', items: pointSchema },
      },
      required: ['activeSlot', 'activeCharacter', 'bombs', 'switches', 'targets', 'sensors'],
    },
  };

  // Gemini 3.7+ & 4 REST API expects nested thinkingConfig.thinkingLevel
  if (
    config.model.startsWith('gemini-4') ||
    config.model.startsWith('gemini-3.8') ||
    config.model.startsWith('gemini-3.7')
  ) {
    generationConfig.thinkingConfig = {
      thinkingLevel: config.thinkingLevel,
    };
  }

  const bodyStr = JSON.stringify({
    contents: [
      {
        parts: [
          {
            inline_data: {
              mime_type: 'image/jpeg',
              data: base64,
            },
          },
          { text: ANALYSIS_PROMPT },
        ],
      },
    ],
    generationConfig,
  });

  // Automatic retry on temporary HTTP 503 high-demand spikes
  let res: Response | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: bodyStr,
    });
    if (res.status !== 503 || attempt === 2) {
      break;
    }
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
  }

  if (!res) {
    throw new Error('網路連線失敗，請檢查網路後重試');
  }

  if (!res.ok) {
    let detail = '';
    try {
      const errJson = await res.json();
      detail = errJson?.error?.message ?? '';
    } catch {
      // ignore
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `API Key 無效或權限不足（HTTP ${res.status}）${detail ? `：${detail}` : ''}`
      );
    }
    if (res.status === 400) {
      if (detail.toLowerCase().includes('location is not supported')) {
        throw new Error(
          '目前所在地區（如香港）受 Google AI Studio 地區限制，請切換 VPN（例如台灣／日本／美國）後重試'
        );
      }
      throw new Error(`請求格式錯誤（HTTP 400）${detail ? `：${detail}` : ''}`);
    }
    if (res.status === 429) {
      throw new Error('免費 API 請求頻率已達上限，請稍候幾秒再試');
    }
    if (res.status === 404) {
      throw new Error(
        `找不到模型 ${config.model}（HTTP 404），請在 AI 設定按「測試並載入可用模型」切換`
      );
    }
    if (res.status === 503) {
      throw new Error(
        'Gemini 4 Hydrogen 暫時尖峰忙碌（HTTP 503），請再點一次「AI 辨識全場」或暫時切換至 Gemini 3.5 Flash Lite'
      );
    }
    throw new Error(`Gemini API 錯誤（HTTP ${res.status}）${detail ? `：${detail}` : ''}`);
  }

  const json = await res.json();
  const textParts: string[] =
    json?.candidates?.[0]?.content?.parts
      ?.filter((p: { text?: string; thought?: boolean }) => typeof p.text === 'string' && !p.thought)
      .map((p: { text: string }) => p.text) ?? [];

  const rawText = textParts.join('\n').trim();
  if (!rawText) {
    throw new Error('AI 未回傳可解析的座標結果，請重試');
  }

  // Strip optional markdown code fences just in case
  const cleanJson = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const parsed = JSON.parse(cleanJson) as RawGeminiPayload;

  const toImgPoint = (p?: RawPoint): Point | null => {
    if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') return null;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    const x = cropX + (Math.max(0, Math.min(1000, p.x)) / 1000) * cropW;
    const y = cropY + (Math.max(0, Math.min(1000, p.y)) / 1000) * cropH;
    // Ignore points accidentally placed below the yellow HP bar (in the deck!)
    if (y > box.hpBarY - 6) return null;
    return {
      x: Math.max(box.left - box.ballRadius, Math.min(box.right + box.ballRadius, x)),
      y: Math.max(box.top - box.ballRadius, Math.min(box.bottom + box.ballRadius, y)),
    };
  };

  const activeSlot: CharacterSlot | null =
    parsed.activeSlot && parsed.activeSlot >= 1 && parsed.activeSlot <= 4
      ? (Math.round(parsed.activeSlot) as CharacterSlot)
      : null;

  const rawActive = toImgPoint(parsed.activeCharacter);
  const activeCharacter = rawActive
    ? {
        x: Math.max(box.left, Math.min(box.right, rawActive.x)),
        y: Math.max(box.top, Math.min(box.bottom, rawActive.y)),
      }
    : null;

  const s = img.naturalWidth / 640;
  const markers: StageMarker[] = [];

  const pushPoints = (
    list: RawPoint[] | undefined,
    type: StageMarker['type'],
    radius: number,
    prefix: string
  ) => {
    if (!Array.isArray(list)) return;
    list.forEach((rp, idx) => {
      const pt = toImgPoint(rp);
      if (!pt) return;
      // Avoid duplicate markers stacked within 18 internal px
      const dup = markers.some(
        (m) => m.type === type && Math.hypot(m.x - pt.x, m.y - pt.y) < 18 * s
      );
      if (dup) return;
      markers.push({
        id: `ai_${prefix}_${idx}_${Math.round(pt.x)}_${Math.round(pt.y)}`,
        type,
        x: pt.x,
        y: pt.y,
        radius,
      });
    });
  };

  pushPoints(parsed.bombs, 'bomb', 28 * s, 'bm');
  pushPoints(parsed.switches, 'switch', 30 * s, 'sw');
  pushPoints(parsed.targets, 'target', 44 * s, 'tg');
  pushPoints(parsed.sensors, 'sensor', 26 * s, 'sn');

  return {
    activeSlot,
    activeCharacter,
    markers,
  };
}
