import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bomb,
  Bot,
  Compass,
  Crosshair,
  ExternalLink,
  Eye,
  EyeOff,
  HelpCircle,
  ImagePlus,
  Loader2,
  LocateFixed,
  RefreshCw,
  ScanSearch,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  AimStyle,
  BounceBox,
  Point,
  SensorPreference,
  SolverCandidate,
  StageMarker,
  ToolMode,
} from './types';
import {
  evaluateCerebolaRoute,
  normalizeAngleDeg,
  solveBestRoutes,
  tracePiercePath,
} from './engine/physics';
import {
  autoDetectCerebolaMarkers,
  clearCalibration,
  detectStageBounceBox,
  saveCalibration,
} from './engine/stageDetect';
import {
  CharacterSlot,
  detectActiveCharacter,
} from './engine/activeDetect';
import {
  analyzeStageWithGemini,
  GeminiConfig,
  GeminiModelId,
  GeminiThinkingLevel,
  listAvailableGeminiModels,
  loadGeminiConfig,
  PRESET_GEMINI_MODELS,
  saveGeminiConfig,
} from './engine/geminiDetect';
import { SimulatorCanvas } from './components/SimulatorCanvas';

const BOUNCE_OPTIONS = [2, 3, 4, 5, 6];
const SLOT_LABELS: Record<CharacterSlot, string> = {
  1: '1st',
  2: '2nd',
  3: '3rd',
  4: '4th',
};

export const App: React.FC = () => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [box, setBox] = useState<BounceBox | null>(null);
  const [origin, setOrigin] = useState<Point>({ x: 320, y: 1200 });
  const [angleDeg, setAngleDeg] = useState<number>(321.5);
  const [maxBounces, setMaxBounces] = useState<number>(4);
  const [mode, setMode] = useState<ToolMode>('aim');
  const [aimStyle, setAimStyle] = useState<AimStyle>('slingshot');
  const [showBounceBox, setShowBounceBox] = useState<boolean>(true);
  const [showAimArrow, setShowAimArrow] = useState<boolean>(true);

  const [markers, setMarkers] = useState<StageMarker[]>([]);
  const [activeSlot, setActiveSlot] = useState<CharacterSlot | null>(null);
  const [detectedSlots, setDetectedSlots] = useState<Partial<Record<CharacterSlot, Point>>>({});
  const [sensorPref, setSensorPref] = useState<SensorPreference>('any');
  const [solverResults, setSolverResults] = useState<SolverCandidate[]>([]);
  const [activeCandidateIdx, setActiveCandidateIdx] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState<boolean>(false);
  const [showAiSettings, setShowAiSettings] = useState<boolean>(false);
  const [geminiConfig, setGeminiConfig] = useState<GeminiConfig>(() => loadGeminiConfig());
  const [draftKey, setDraftKey] = useState<string>(() => loadGeminiConfig().apiKey);
  const [showKeyText, setShowKeyText] = useState<boolean>(false);
  const [isAiRunning, setIsAiRunning] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [isTestingKey, setIsTestingKey] = useState<boolean>(false);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([]);
  const [keyTestMsg, setKeyTestMsg] = useState<string | null>(null);
  const aiReqIdRef = useRef<number>(0);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(t);
  }, [toast]);

  const runGeminiAnalysis = useCallback(
    async (targetImg: HTMLImageElement, targetBox: BounceBox, cfg: GeminiConfig) => {
      if (!cfg.apiKey.trim()) {
        setShowAiSettings(true);
        return;
      }
      const reqId = ++aiReqIdRef.current;
      setIsAiRunning(true);
      setAiError(null);
      try {
        const res = await analyzeStageWithGemini(targetImg, targetBox, cfg);
        // Ignore stale response if user uploaded another screenshot mid-flight
        if (reqId !== aiReqIdRef.current) return;

        if (res.activeSlot) {
          setActiveSlot(res.activeSlot);
        }
        if (res.activeCharacter) {
          setOrigin(res.activeCharacter);
          if (res.activeSlot) {
            setDetectedSlots((prev) => ({
              ...prev,
              [res.activeSlot!]: res.activeCharacter!,
            }));
          }
        }
        setMarkers(res.markers);
        setSolverResults([]);
        setActiveCandidateIdx(null);
        setMode('aim');

        const bCnt = res.markers.filter((m) => m.type === 'bomb').length;
        const sCnt = res.markers.filter((m) => m.type === 'switch').length;
        const tCnt = res.markers.filter((m) => m.type === 'target').length;
        const slotTxt = res.activeSlot ? `${SLOT_LABELS[res.activeSlot]}・` : '';
        showToast(`AI 辨識完成：${slotTxt}${bCnt} 炸彈・${sCnt} 開關・${tCnt} 目標`);
      } catch (err) {
        if (reqId !== aiReqIdRef.current) return;
        const msg = err instanceof Error ? err.message : 'AI 分析失敗，請重試';
        setAiError(msg);
      } finally {
        if (reqId === aiReqIdRef.current) {
          setIsAiRunning(false);
        }
      }
    },
    [showToast]
  );

  // Load image from URL / object URL and initialize stage detection
  const loadImageUrl = useCallback(
    (url: string, options?: { isDemo?: boolean; revokeAfter?: boolean }) => {
      const img = new Image();
      img.onload = () => {
        const detectedBox = detectStageBounceBox(img);
        const activeInfo = detectActiveCharacter(img, detectedBox);
        setImage(img);
        setBox(detectedBox);
        setOrigin(activeInfo.position);
        setActiveSlot(activeInfo.activeSlot);
        setDetectedSlots(activeInfo.allSlots);
        setSolverResults([]);
        setActiveCandidateIdx(null);

        const slotLabel = SLOT_LABELS[activeInfo.activeSlot];

        if (options?.isDemo) {
          const s = img.naturalWidth / 640;
          setAngleDeg(122.0);
          const autoMarkers = autoDetectCerebolaMarkers(img, detectedBox);
          const bossTarget: StageMarker = {
            id: 'demo_target_boss',
            type: 'target',
            x: Math.round(176 * s),
            y: Math.round(detectedBox.bottom - 165 * s),
            radius: 48 * s,
          };
          setMarkers([...autoMarkers, bossTarget]);
          setMode('aim');
          const bCnt = autoMarkers.filter((m) => m.type === 'bomb').length;
          const sCnt = autoMarkers.filter((m) => m.type === 'switch').length;
          showToast(
            `自動鎖定行動角色 ${slotLabel}，並偵測 ${bCnt} 顆炸彈、${sCnt} 個開關`
          );
        } else {
          // Point initial ray cleanly toward stage center so it's immediately visible
          const centerX = (detectedBox.left + detectedBox.right) / 2;
          const centerY = (detectedBox.top + detectedBox.bottom) / 2;
          const initDeg = normalizeAngleDeg(
            (Math.atan2(centerY - activeInfo.position.y, centerX - activeInfo.position.x) *
              180) /
              Math.PI
          );
          setAngleDeg(Math.round(initDeg * 10) / 10);
          setMarkers([]);
          setMode('aim');

          if (geminiConfig.apiKey && geminiConfig.autoRunOnUpload) {
            showToast('已載入截圖，正在用 Gemini 4 Hydrogen 分析全場...');
            void runGeminiAnalysis(img, detectedBox, geminiConfig);
          } else {
            showToast(`已本機定位 ${slotLabel}（設定 Gemini AI 可自動辨識全場）`);
          }
        }

        if (options?.revokeAfter) {
          URL.revokeObjectURL(url);
        }
      };
      img.onerror = () => {
        showToast('圖片載入失敗，請重新選擇截圖');
      };
      img.src = url;
    },
    [geminiConfig, runGeminiAnalysis, showToast]
  );

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    loadImageUrl(url, { revokeAfter: true });
    e.target.value = '';
  };

  // Support Cmd+V / Ctrl+V clipboard screenshot paste (great on Mac + Universal Clipboard)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            const url = URL.createObjectURL(file);
            loadImageUrl(url, { revokeAfter: true });
            e.preventDefault();
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [loadImageUrl]);

  // Keyboard fine-angle controls on desktop
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!image) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const step = e.shiftKey ? 1 : 0.2;
        setAngleDeg((prev) => normalizeAngleDeg(prev - step));
        setActiveCandidateIdx(null);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        const step = e.shiftKey ? 1 : 0.2;
        setAngleDeg((prev) => normalizeAngleDeg(prev + step));
        setActiveCandidateIdx(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [image]);

  // Real-time Pierce path + Cerebola route evaluation
  const evaluation = useMemo(() => {
    if (!box) {
      return evaluateCerebolaRoute([], [], 30);
    }
    const segs = tracePiercePath(origin, angleDeg, box, maxBounces);
    return evaluateCerebolaRoute(segs, markers, box.ballRadius);
  }, [origin, angleDeg, box, maxBounces, markers]);

  const handleAutoDetect = () => {
    if (!image || !box) return;
    const detected = autoDetectCerebolaMarkers(image, box);
    // Keep user-placed targets & sensors, replace auto bombs/switches
    const kept = markers.filter((m) => m.type === 'target' || m.type === 'sensor');
    setMarkers([...kept, ...detected]);
    setSolverResults([]);
    setActiveCandidateIdx(null);
    const bombCount = detected.filter((m) => m.type === 'bomb').length;
    const swCount = detected.filter((m) => m.type === 'switch').length;
    showToast(`自動偵測到 ${bombCount} 顆炸彈、${swCount} 個開關（可點擊增刪）`);
  };

  const handleSolveBestRoutes = () => {
    if (!box) return;
    if (markers.length === 0) {
      showToast('請先標記「炸彈／目標／開關」，或點擊「自動辨識」');
      setMode('target');
      return;
    }
    const results = solveBestRoutes(origin, box, markers, maxBounces, sensorPref, 5);
    setSolverResults(results);
    if (results.length > 0) {
      setAngleDeg(results[0].angleDeg);
      setActiveCandidateIdx(0);
      setMode('aim');
      showToast(`已找到 ${results.length} 條推薦貫通路徑！`);
    } else {
      setActiveCandidateIdx(null);
      showToast('目前反射次數內找不到符合條件的路徑，試著增加反射次數');
    }
  };

  const handleSaveCalibration = () => {
    if (!image || !box) return;
    saveCalibration(image.naturalWidth, image.naturalHeight, box);
    setMode('aim');
    showToast('已儲存此裝置的牆壁校正設定！');
  };

  const handleResetCalibration = () => {
    if (!image) return;
    clearCalibration(image.naturalWidth, image.naturalHeight);
    const fresh = detectStageBounceBox(image);
    setBox(fresh);
    showToast('已重設為預設校正邊界');
  };

  const nudgeAngle = (delta: number) => {
    setAngleDeg((prev) => normalizeAngleDeg(Math.round((prev + delta) * 10) / 10));
    setActiveCandidateIdx(null);
  };

  const cycleBounces = () => {
    const idx = BOUNCE_OPTIONS.indexOf(maxBounces);
    const next = BOUNCE_OPTIONS[(idx + 1) % BOUNCE_OPTIONS.length];
    setMaxBounces(next);
    setSolverResults([]);
    setActiveCandidateIdx(null);
  };

  const cycleSensorPref = () => {
    const order: SensorPreference[] = ['any', 'odd', 'even'];
    const next = order[(order.indexOf(sensorPref) + 1) % order.length];
    setSensorPref(next);
  };

  const markerCounts = useMemo(() => {
    return {
      bomb: markers.filter((m) => m.type === 'bomb').length,
      target: markers.filter((m) => m.type === 'target').length,
      switch: markers.filter((m) => m.type === 'switch').length,
      sensor: markers.filter((m) => m.type === 'sensor').length,
    };
  }, [markers]);

  const modeHint = useMemo(() => {
    switch (mode) {
      case 'origin':
        return '拖曳定位「我方出手角色」中心（附放大鏡精準對齊）';
      case 'bomb':
        return '點擊地圖上的「藍色炸彈」標記；拖曳微調、再點一次刪除';
      case 'target':
        return '點擊「敵人／弱點」作為炸彈安裝目標；再點一次可移除';
      case 'switch':
        return '點擊「紅色開關」；路線若提早踩到開關會即時警告';
      case 'sensor':
        return '點擊「感應器」位置，即時計算經過奇數／偶數次';
      case 'calibrate':
        return '拖曳四邊綠色控點對齊實際反彈牆線，完成後點儲存';
      default:
        return '';
    }
  }, [mode]);

  return (
    <div className="app-shell">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden-input"
        onChange={handleFileChange}
      />

      {/* Top Navigation Bar */}
      <header className="top-bar">
        <div className="brand">
          <span className="brand-dot" />
          <div className="brand-text">
            <span className="brand-title">貫通路徑模擬</span>
            <span className="brand-sub">黎絕・瑟雷波拉</span>
          </div>
        </div>

        <div className="top-actions">
          {image && activeSlot && (
            <button
              className={`icon-pill active-slot-pill ${mode === 'origin' ? 'slot-editing' : ''}`}
              onClick={() => setMode(mode === 'origin' ? 'aim' : 'origin')}
              title="目前行動角色，點擊可切換或微調起點"
            >
              <span className="slot-dot" />
              <span>{SLOT_LABELS[activeSlot]}</span>
            </button>
          )}

          <button
            className={`icon-pill ${geminiConfig.apiKey ? 'ai-ready-pill' : ''}`}
            onClick={() => {
              setDraftKey(geminiConfig.apiKey);
              setShowAiSettings(true);
            }}
            title="Gemini 4 Hydrogen AI 辨識設定"
          >
            <Bot size={14} />
            <span>{geminiConfig.apiKey ? 'AI' : 'AI設定'}</span>
          </button>

          <button
            className="icon-pill primary-pill"
            onClick={() => fileInputRef.current?.click()}
          >
            <ImagePlus size={15} />
            <span>{image ? '換圖' : '上傳'}</span>
          </button>

          {image && (
            <button
              className={`icon-btn ${mode === 'calibrate' ? 'active-green' : ''}`}
              onClick={() => setMode(mode === 'calibrate' ? 'aim' : 'calibrate')}
              aria-label="校正牆壁邊界"
              title="校正牆壁邊界"
            >
              <SlidersHorizontal size={16} />
            </button>
          )}

          <button
            className="icon-btn"
            onClick={() => setShowHelp(true)}
            aria-label="使用說明"
          >
            <HelpCircle size={17} />
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      {!image || !box ? (
        <main className="empty-state">
          <div className="hero-card">
            <div className="hero-badge">怪物彈珠 貫通專用・實戰校準</div>
            <h1>上傳關卡截圖，即時模擬最佳貫通反彈路徑</h1>
            <p className="hero-desc">
              針對黎絕「瑟雷波拉（破碎的約定）」的<strong>保存安裝炸彈</strong>
              機制打造：精準計算四面牆反彈、即時驗證「回收炸彈 → 安裝目標 →
              踩開關引爆」順序，一鍵掃描 360° 最佳角度。
            </p>

            <button
              className="cta-upload"
              onClick={() => fileInputRef.current?.click()}
            >
              <ImagePlus size={20} />
              <span>從相簿選擇截圖</span>
            </button>

            <button
              className="cta-demo"
              onClick={() => loadImageUrl('./demo-stage.jpg', { isDemo: true })}
            >
              <Sparkles size={17} />
              <span>載入瑟雷波拉範例截圖體驗</span>
            </button>

            <div className="hero-tips">
              <div>• 上傳截圖自動辨識「目前行動角色（1st～4th）」並鎖定起點</div>
              <div>• 支援 iPhone Safari「加入主畫面」全螢幕使用</div>
              <div>• 已依 60fps 實戰影片校正內部牆壁反彈比例</div>
            </div>
          </div>
        </main>
      ) : (
        <>
          {/* Live Route Evaluation & Contextual Strip */}
          <div className="status-strip">
            {mode === 'calibrate' ? (
              <div className="context-row">
                <span className="hint-text">{modeHint}</span>
                <div className="context-btns">
                  <button className="mini-btn" onClick={handleResetCalibration}>
                    <RefreshCw size={13} />
                    重設
                  </button>
                  <button className="mini-btn accent-green" onClick={handleSaveCalibration}>
                    儲存校正
                  </button>
                </div>
              </div>
            ) : mode !== 'aim' ? (
              <div className="context-row">
                {mode === 'origin' ? (
                  <div className="slot-jump-bar">
                    <span className="slot-jump-label">快速鎖定：</span>
                    {([1, 2, 3, 4] as CharacterSlot[]).map((sl) => {
                      const pos = detectedSlots[sl];
                      const isCur = activeSlot === sl;
                      return (
                        <button
                          key={sl}
                          className={`slot-chip ${isCur ? 'is-active' : ''} ${!pos ? 'is-dim' : ''}`}
                          disabled={!pos}
                          onClick={() => {
                            if (!pos) return;
                            setOrigin(pos);
                            setActiveSlot(sl);
                            setSolverResults([]);
                            setActiveCandidateIdx(null);
                            showToast(`已切換起點至 ${SLOT_LABELS[sl]}`);
                          }}
                        >
                          {SLOT_LABELS[sl]}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <span className="hint-text">{modeHint}</span>
                )}
                <div className="context-btns">
                  {mode !== 'origin' && (
                    <>
                      <button
                        className="mini-btn accent-ai"
                        disabled={isAiRunning}
                        onClick={() => image && box && void runGeminiAnalysis(image, box, geminiConfig)}
                      >
                        {isAiRunning ? (
                          <Loader2 size={13} className="spin" />
                        ) : (
                          <Bot size={13} />
                        )}
                        AI 辨識
                      </button>
                      <button className="mini-btn accent-cyan" onClick={handleAutoDetect}>
                        <ScanSearch size={13} />
                        本機偵測
                      </button>
                      {markers.length > 0 && (
                        <button
                          className="mini-btn danger-btn"
                          onClick={() => {
                            setMarkers([]);
                            setSolverResults([]);
                            setActiveCandidateIdx(null);
                            showToast('已清除全部標記');
                          }}
                        >
                          <Trash2 size={13} />
                          清除
                        </button>
                      )}
                    </>
                  )}
                  <button className="mini-btn accent-blue" onClick={() => setMode('aim')}>
                    完成
                  </button>
                </div>
              </div>
            ) : (
              <div className={`route-banner status-${evaluation.status}`}>
                <div className="route-summary">
                  {isAiRunning ? '✨ Gemini 4 Hydrogen 正在分析場上角色與物件...' : evaluation.summary}
                </div>
                <div className="route-chips">
                  {markers.length > 0 && (
                    <>
                      <span className="chip">回收 {evaluation.bombsCollected} 顆</span>
                      <span className="chip">安裝 Lv.{evaluation.bestAttachLevel}</span>
                      {evaluation.sensorCount > 0 && (
                        <span className="chip chip-purple">
                          感應器 ×{evaluation.sensorCount}（
                          {evaluation.sensorCount % 2 === 1 ? '奇' : '偶'}）
                        </span>
                      )}
                    </>
                  )}
                  <button
                    className="mini-btn accent-ai"
                    disabled={isAiRunning}
                    onClick={() => image && box && void runGeminiAnalysis(image, box, geminiConfig)}
                  >
                    {isAiRunning ? (
                      <Loader2 size={13} className="spin" />
                    ) : (
                      <Bot size={13} />
                    )}
                    {isAiRunning ? '分析中' : 'AI 辨識全場'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Interactive 60fps Canvas */}
          <main className="stage-area">
            <SimulatorCanvas
              image={image}
              box={box}
              origin={origin}
              angleDeg={angleDeg}
              evaluation={evaluation}
              markers={markers}
              mode={mode}
              aimStyle={aimStyle}
              showBounceBox={showBounceBox}
              showAimArrow={showAimArrow}
              onChangeOrigin={(p) => {
                setOrigin(p);
                setSolverResults([]);
                setActiveCandidateIdx(null);
              }}
              onChangeAngle={(deg) => {
                setAngleDeg(deg);
                setActiveCandidateIdx(null);
              }}
              onChangeMarkers={(next) => {
                setMarkers(next);
                setSolverResults([]);
                setActiveCandidateIdx(null);
              }}
              onChangeBox={setBox}
            />

            {aiError && (
              <div className="ai-error-banner">
                <span>{aiError}</span>
                <button
                  className="ai-error-close"
                  onClick={() => setAiError(null)}
                  aria-label="關閉錯誤訊息"
                >
                  <X size={14} />
                </button>
              </div>
            )}

            {toast && <div className="toast-pill">{toast}</div>}
          </main>

          {/* Bottom Ergonomic Thumb Dock */}
          <footer className="bottom-dock">
            {/* Solver Candidate Strip (when results exist) */}
            {solverResults.length > 0 && (
              <div className="solver-strip">
                <div className="solver-scroll">
                  {solverResults.map((cand, idx) => {
                    const ev = cand.evaluation;
                    const active = activeCandidateIdx === idx;
                    return (
                      <button
                        key={idx}
                        className={`cand-card ${active ? 'active' : ''}`}
                        onClick={() => {
                          setAngleDeg(cand.angleDeg);
                          setActiveCandidateIdx(idx);
                          setMode('aim');
                        }}
                      >
                        <span className="cand-rank">推薦 #{idx + 1}</span>
                        <span className="cand-info">
                          {ev.detonated
                            ? `Lv.${ev.bestAttachLevel} 引爆・${ev.detonationBounces ?? 0}反`
                            : ev.bombsAttached > 0
                              ? `安裝 Lv.${ev.bestAttachLevel}`
                              : `回收 ${ev.bombsCollected}`}
                        </span>
                        <span className="cand-angle">{cand.angleDeg.toFixed(1)}°</span>
                      </button>
                    );
                  })}
                </div>
                <button
                  className="close-solver"
                  onClick={() => {
                    setSolverResults([]);
                    setActiveCandidateIdx(null);
                  }}
                  aria-label="關閉推薦結果"
                >
                  <X size={15} />
                </button>
              </div>
            )}

            {/* Fine-Angle & Quick Settings Strip */}
            <div className="aim-controls">
              <div className="nudge-group">
                <button className="nudge-btn" onClick={() => nudgeAngle(-1)}>
                  -1°
                </button>
                <button className="nudge-btn" onClick={() => nudgeAngle(-0.2)}>
                  -0.2°
                </button>
                <div className="angle-readout">{angleDeg.toFixed(1)}°</div>
                <button className="nudge-btn" onClick={() => nudgeAngle(0.2)}>
                  +0.2°
                </button>
                <button className="nudge-btn" onClick={() => nudgeAngle(1)}>
                  +1°
                </button>
              </div>

              <div className="quick-toggles">
                <button className="toggle-chip" onClick={cycleBounces}>
                  {maxBounces}反
                </button>
                <button
                  className="toggle-chip"
                  onClick={() =>
                    setAimStyle((s) => (s === 'slingshot' ? 'direct' : 'slingshot'))
                  }
                >
                  {aimStyle === 'slingshot' ? '拉弓' : '直指'}
                </button>
                <button
                  className={`toggle-chip ${showAimArrow ? 'on' : ''}`}
                  onClick={() => setShowAimArrow((v) => !v)}
                >
                  箭頭
                </button>
                <button
                  className={`toggle-chip ${showBounceBox ? 'on' : ''}`}
                  onClick={() => setShowBounceBox((v) => !v)}
                >
                  牆線
                </button>
                {markerCounts.sensor > 0 && (
                  <button className="toggle-chip on-purple" onClick={cycleSensorPref}>
                    感應:
                    {sensorPref === 'any' ? '不限' : sensorPref === 'odd' ? '奇' : '偶'}
                  </button>
                )}
              </div>
            </div>

            {/* Smooth 360° Angle Scrubber */}
            <div className="scrubber-row">
              <input
                type="range"
                min={0}
                max={359.9}
                step={0.1}
                value={angleDeg}
                onChange={(e) => {
                  setAngleDeg(parseFloat(e.target.value));
                  setActiveCandidateIdx(null);
                }}
                className="angle-slider"
                aria-label="角度微調滑桿"
              />
            </div>

            {/* Primary Mode Toolbar */}
            <nav className="mode-bar">
              <button
                className={`mode-btn ${mode === 'aim' ? 'active' : ''}`}
                onClick={() => setMode('aim')}
              >
                <Compass size={18} />
                <span>瞄準</span>
              </button>

              <button
                className={`mode-btn ${mode === 'origin' ? 'active' : ''}`}
                onClick={() => setMode('origin')}
              >
                <LocateFixed size={18} />
                <span>起點</span>
              </button>

              <button
                className={`mode-btn ${mode === 'bomb' ? 'active active-cyan' : ''}`}
                onClick={() => setMode('bomb')}
              >
                <Bomb size={18} />
                <span>炸彈{markerCounts.bomb > 0 ? `(${markerCounts.bomb})` : ''}</span>
              </button>

              <button
                className={`mode-btn ${mode === 'target' ? 'active active-amber' : ''}`}
                onClick={() => setMode('target')}
              >
                <Crosshair size={18} />
                <span>目標{markerCounts.target > 0 ? `(${markerCounts.target})` : ''}</span>
              </button>

              <button
                className={`mode-btn ${mode === 'switch' ? 'active active-rose' : ''}`}
                onClick={() => setMode('switch')}
              >
                <Square size={17} />
                <span>開關{markerCounts.switch > 0 ? `(${markerCounts.switch})` : ''}</span>
              </button>

              <button
                className={`mode-btn ${mode === 'sensor' ? 'active active-purple' : ''}`}
                onClick={() => setMode('sensor')}
              >
                <Zap size={18} />
                <span>感應{markerCounts.sensor > 0 ? `(${markerCounts.sensor})` : ''}</span>
              </button>

              <button className="mode-btn solve-btn" onClick={handleSolveBestRoutes}>
                <Sparkles size={18} />
                <span>找路徑</span>
              </button>
            </nav>
          </footer>
        </>
      )}

      {/* Gemini 4 Hydrogen AI Settings Modal */}
      {showAiSettings && (
        <div className="modal-backdrop" onClick={() => setShowAiSettings(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>Gemini AI 全場辨識設定（v1.4）</h2>
              <button className="icon-btn" onClick={() => setShowAiSettings(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              <p className="ai-note">
                使用免費的 <strong>Gemini 4 Hydrogen</strong> 視覺模型，可在雜亂的戰鬥截圖中一次精準定位：
                <strong>目前行動角色（1st～4th）</strong>、<strong>藍色炸彈</strong>、
                <strong>紅色開關</strong>、<strong>敵人／BOSS 弱點</strong>與<strong>感應器</strong>。
              </p>

              <a
                className="ai-studio-link"
                href="https://aistudio.google.com/api-keys"
                target="_blank"
                rel="noreferrer"
              >
                <ExternalLink size={15} />
                <span>前往 Google AI Studio 免費取得 API Key</span>
              </a>

              <div className="form-field">
                <label htmlFor="gemini-key-input">Gemini API Key（僅儲存於本機瀏覽器）</label>
                <div className="key-input-wrap">
                  <input
                    id="gemini-key-input"
                    type={showKeyText ? 'text' : 'password'}
                    value={draftKey}
                    onChange={(e) => {
                      setDraftKey(e.target.value);
                      setKeyTestMsg(null);
                    }}
                    placeholder="貼上 Gemini API Key（AIza... 或 AQ...）"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="key-eye-btn"
                    onClick={() => setShowKeyText((v) => !v)}
                    aria-label="顯示或隱藏金鑰"
                  >
                    {showKeyText ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <button
                  type="button"
                  className="mini-btn accent-cyan test-key-btn"
                  disabled={isTestingKey || !draftKey.trim()}
                  onClick={async () => {
                    setIsTestingKey(true);
                    setKeyTestMsg(null);
                    setAiError(null);
                    try {
                      const models = await listAvailableGeminiModels(draftKey);
                      setDiscoveredModels(models);
                      if (models.length === 0) {
                        setKeyTestMsg('連線成功，但未找到可用的 Gemini 模型');
                      } else {
                        // Prefer gemini-4-hydrogen, else first flash model
                        const preferred =
                          models.find((m) => m === 'gemini-4-hydrogen') ??
                          models.find((m) => m.includes('hydrogen')) ??
                          models.find((m) => m.includes('flash') && !m.includes('image') && !m.includes('tts') && !m.includes('live')) ??
                          models[0];
                        setGeminiConfig((prev) => ({ ...prev, model: preferred }));
                        setKeyTestMsg(`連線成功！已偵測 ${models.length} 個可用模型，自動選用 ${preferred}`);
                      }
                    } catch (err) {
                      setKeyTestMsg(err instanceof Error ? err.message : '金鑰測試失敗');
                    } finally {
                      setIsTestingKey(false);
                    }
                  }}
                >
                  {isTestingKey ? <Loader2 size={13} className="spin" /> : <ScanSearch size={13} />}
                  <span>{isTestingKey ? '測試連線中...' : '測試金鑰並載入可用模型'}</span>
                </button>
                {keyTestMsg && <div className="key-test-msg">{keyTestMsg}</div>}
              </div>

              <div className="form-row-2">
                <div className="form-field">
                  <label htmlFor="gemini-model-select">模型</label>
                  <select
                    id="gemini-model-select"
                    value={geminiConfig.model}
                    onChange={(e) =>
                      setGeminiConfig((prev) => ({
                        ...prev,
                        model: e.target.value as GeminiModelId,
                      }))
                    }
                  >
                    {discoveredModels.length > 0
                      ? discoveredModels.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))
                      : PRESET_GEMINI_MODELS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))}
                  </select>
                </div>

                <div className="form-field">
                  <label htmlFor="gemini-think-select">思考深度</label>
                  <select
                    id="gemini-think-select"
                    value={geminiConfig.thinkingLevel}
                    onChange={(e) =>
                      setGeminiConfig((prev) => ({
                        ...prev,
                        thinkingLevel: e.target.value as GeminiThinkingLevel,
                      }))
                    }
                  >
                    <option value="low">快速（Low・推薦）</option>
                    <option value="medium">更精準（Medium）</option>
                  </select>
                </div>
              </div>

              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={geminiConfig.autoRunOnUpload}
                  onChange={(e) =>
                    setGeminiConfig((prev) => ({
                      ...prev,
                      autoRunOnUpload: e.target.checked,
                    }))
                  }
                />
                <span>上傳新截圖時自動執行 AI 全場辨識</span>
              </label>

              <div className="modal-footer-btns">
                {geminiConfig.apiKey && (
                  <button
                    className="mini-btn danger-btn modal-action-btn"
                    onClick={() => {
                      const cleared: GeminiConfig = { ...geminiConfig, apiKey: '' };
                      setGeminiConfig(cleared);
                      setDraftKey('');
                      saveGeminiConfig(cleared);
                      showToast('已清除本機儲存的 API Key');
                    }}
                  >
                    清除金鑰
                  </button>
                )}

                <button
                  className="cta-save-ai"
                  onClick={() => {
                    const updated: GeminiConfig = {
                      ...geminiConfig,
                      apiKey: draftKey.trim(),
                    };
                    setGeminiConfig(updated);
                    saveGeminiConfig(updated);
                    setShowAiSettings(false);
                    if (updated.apiKey && image && box) {
                      void runGeminiAnalysis(image, box, updated);
                    } else if (updated.apiKey) {
                      showToast('已儲存 Gemini 4 Hydrogen 設定！');
                    }
                  }}
                >
                  {image && draftKey.trim() ? '儲存並立即 AI 辨識' : '儲存設定'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Help Modal in Traditional Chinese */}
      {showHelp && (
        <div className="modal-backdrop" onClick={() => setShowHelp(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>使用指南｜黎絕 瑟雷波拉</h2>
              <button className="icon-btn" onClick={() => setShowHelp(false)}>
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
              <section>
                <h3>1. 快速操作流程（每回合約 10 秒）</h3>
                <ol>
                  <li>在《怪物彈珠》截圖後，點上方「上傳截圖」選取最新截圖。</li>
                  <li>
                    切到「<strong>起點</strong>」拖曳對準目前行動角色中心（上方會自動出現放大鏡）。
                  </li>
                  <li>
                    切回「<strong>瞄準</strong>」在畫面任意處像遊戲一樣拉弓，即可預覽最多 6 次反彈與首段參考準星。
                  </li>
                </ol>
              </section>

              <section>
                <h3>2. 保存安裝炸彈「最佳路徑」求解</h3>
                <ul>
                  <li>
                    點「<strong>自動辨識</strong>」可一鍵偵測場上的藍色炸彈與紅色開關，再點「<strong>目標</strong>」標記要安裝炸彈的敵人／弱點。
                  </li>
                  <li>
                    按下右下角「<strong>找路徑</strong>」，工具會於 0.01 秒內掃描 360°，優先找出「<strong>收集 4 顆炸彈 → 安裝到目標 → 最後踩開關引爆</strong>」且不早踩開關的前 5 條最佳角度！
                  </li>
                  <li>
                    若關卡有弱點感應器，可標記「<strong>感應</strong>」並切換求解偏好（奇數／偶數次）。
                  </li>
                </ul>
              </section>

              <section>
                <h3>3. 如何精準複製回遊戲？</h3>
                <p>
                  觀察首段藍色箭頭與<strong>第 1 次撞牆的白色雙環準星</strong>（以及路徑經過的牆角、炸彈、敵人邊緣），切回遊戲後把遊戲內箭頭對準同一個地標拉放即可！
                </p>
              </section>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
