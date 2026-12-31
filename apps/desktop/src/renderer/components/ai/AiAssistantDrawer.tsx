import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Loader2,
  Mic,
  Send,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
  AlertTriangle,
  MapPin,
  Navigation,
  PlaneTakeoff,
  SlidersHorizontal,
} from 'lucide-react';
import {
  GEMINI_4_MODELS,
  GEMINI_THINKING_LEVELS,
  geminiModelDisplayName,
  type GeminiThinkingLevel,
} from '../../../shared/ai-gemini';
import { AI_TOOLS, aiToolInputSchema } from '../../../shared/ai-tools/definitions';
import {
  buildLiveStatusSnapshot,
  formatLiveStatusBrief,
  runGeminiChat,
} from '../../ai-tools/gemini-agent';
import { buildTakeoffProcedureSummary } from '../../ai-tools/navigation-tools';
import { runAiTool } from '../../ai-tools/run';
import {
  isTtsSupported,
  speakText,
  stopSpeaking,
  VoiceRecorder,
  type RecordedAudioClip,
} from '../../ai-tools/voice-controller';
import { useAiAssistantStore, type AiToolBadge } from '../../stores/ai-assistant-store';
import { useArduPilotSitlStore } from '../../stores/ardupilot-sitl-store';
import { useConnectionStore } from '../../stores/connection-store';
import { usePx4SitlStore } from '../../stores/px4-sitl-store';
import { useSettingsStore } from '../../stores/settings-store';
import { useTelemetryStore } from '../../stores/telemetry-store';

const QUICK_PROMPTS = [
  '回報目前 SITL / 實機的完整狀態',
  '自動起飛到 50 米高度',
  '導航到台北 101（高度 30m）',
  '檢查目前有沒有 Pre-Arm 或警告訊息',
] as const;

const SYSTEM_BASE = `你是 ArduDeck 內建的智慧飛控助理，協助操作員管理 ArduPilot / PX4 / iNav 實機與 SITL 模擬器。

你的核心能力與原則：
1. 每次回覆前你會收到一份最新的 [LIVE ARDUDECK STATUS] 即時摘要，同時你擁有 ArduDeck 工具可以主動查詢最新狀態：
   - get_vehicle_snapshot：完整連線、SITL、飛控模式、解鎖狀態、姿態、位置、GPS、電池、VFR HUD、風速、EKF、RC RSSI、近期訊息、任務數量
   - get_recent_messages：最新 MAVLink STATUSTEXT（Pre-Arm 錯誤、警告、模式切換等）
   - search_location：把地名、地標或地址（例如「台北 101」、「中正紀念堂」）精準轉換成經緯度並計算與載具的距離
   - propose_takeoff：發起自動起飛程序，會在畫面上顯示起飛確認卡片（載具類型、目標高度、完整起飛流程），**必須由操作員按下「確認自動起飛」才會解鎖並起飛**。旋翼機會自動解鎖並垂直爬升到指定高度懸停；定翼機會設定起飛高度並進入 TAKEOFF 模式起飛爬升後自動盤旋（Loiter）；VTOL 會執行垂直起飛。
   - propose_flight_mode：切換載具飛行模式（支援 TAKEOFF、GUIDED、LOITER、RTL、LAND、AUTO、STABILIZE、ALT_HOLD、POSHOLD、FBWA、FBWB、CRUISE、MANUAL、QSTABILIZE、QHOVER、QLOITER、QLAND、QRTL 以及 PX4 的 Takeoff / Hold / Return / Land / Mission / Position）。**你完全具備切換飛行模式（包含 TAKEOFF）的能力**——呼叫此工具會在畫面上跳出確認卡片，等操作員按下確認按鈕後才真正送出模式切換（若為 TAKEOFF 也可勾選同時解鎖與設定起飛高度）。
   - propose_goto：發起即時 Guided 導航（MAV_CMD_DO_REPOSITION），會在畫面上顯示確認卡片（目的地、座標、距離、可調整高度），**必須由操作員按下「確認導航飛往」才會送出飛控指令**；若未解鎖操作員也可選擇改加入任務規劃
   - get_parameter / list_parameters：讀取飛控參數
   - get_setup_status / get_vehicle_profile：檢查設定進度與機體設定
   - get_mission / list_areas / get_flight_estimate：讀取規劃任務與預估續航
   - get_flight_log / query_flight_log：分析已開啟的飛行日誌
   - propose_parameters / propose_mission / propose_fence：提出修改建議（所有修改都會先跳出確認視窗給操作員審查，不會直接寫入飛控）
2. 當使用者要求起飛（例如「起飛到 100 米高度」、「自動起飛」、「定翼機起飛盤旋」）：
   - 直接呼叫 **propose_takeoff**（帶入目標高度 \`altitudeM\`），讓操作員在卡片確認後再自動解鎖並起飛。
3. 當使用者要求切換飛行模式（例如「切換到 TAKEOFF」、「切到 RTL 返航」、「切到 Loiter / Land / Guided / Auto / FBWA」）：
   - **不要回答自己無法切換模式**！直接呼叫 **propose_flight_mode**，讓操作員在確認卡片按下確認後自動切換。
4. 當使用者要求「導航到某地標／地址」（例如「導航到台北 101」）：
   - **務必先呼叫 search_location 查詢精準經緯度**（不要只靠記憶猜測座標）。
   - 找到座標後，再呼叫 **propose_goto** 顯示導航確認卡片給操作員審查（若使用者明確只要規劃多點任務，則改用 propose_mission）。
5. 當使用者詢問目前 SITL 或實機狀態（模式、解鎖、電量、高度、速度、GPS、姿態、最新警告訊息）：
   - **若 [LIVE ARDUDECK STATUS] 已包含所需資訊，請直接簡潔回答，不要重複呼叫 get_vehicle_snapshot / get_recent_messages**（以大幅降低回應延遲）。
   - 只有在需要查詢 [LIVE ARDUDECK STATUS] 未涵蓋的細節（參數、任務、日誌、完整訊息列表）或使用者明確要求重新完整健檢時，才呼叫對應工具。
6. 回覆請簡潔、結構清楚、使用繁體中文（若使用者以英文提問則改用英文）。重要警告或安全風險請明確標示。
7. 若目前未連線且 SITL 未啟動，依然可以正常回答所有飛控、調參、硬體、任務規劃與 ArduDeck 操作問題。`;

const ASSISTANT_TOOL_DEFS = AI_TOOLS.map((tool) => ({
  name: tool.name,
  description: tool.description,
  inputSchema: aiToolInputSchema(tool),
}));

const CLAUDE_TOOL_DEFS = AI_TOOLS.map((tool) => ({
  name: tool.name,
  description: tool.description,
  input_schema: aiToolInputSchema(tool),
}));

const TTS_STORAGE_KEY = 'ardudeck.ai.ttsEnabled';
const AUTO_SEND_STORAGE_KEY = 'ardudeck.ai.voiceAutoSend';
const MIC_DEVICE_STORAGE_KEY = 'ardudeck.ai.micDeviceId';

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    if (v === '1') return true;
    if (v === '0') return false;
  } catch {
    // ignore
  }
  return fallback;
}

function writeBoolPref(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // ignore
  }
}

export function AiAssistantDrawer(): JSX.Element | null {
  const isOpen = useAiAssistantStore((s) => s.isOpen);
  const isBusy = useAiAssistantStore((s) => s.isBusy);
  const error = useAiAssistantStore((s) => s.error);
  const messages = useAiAssistantStore((s) => s.messages);
  const activeTools = useAiAssistantStore((s) => s.activeTools);
  const pendingGoto = useAiAssistantStore((s) => s.pendingGoto);
  const resolvePendingGoto = useAiAssistantStore((s) => s.resolvePendingGoto);
  const pendingTakeoff = useAiAssistantStore((s) => s.pendingTakeoff);
  const resolvePendingTakeoff = useAiAssistantStore((s) => s.resolvePendingTakeoff);
  const pendingMode = useAiAssistantStore((s) => s.pendingMode);
  const resolvePendingMode = useAiAssistantStore((s) => s.resolvePendingMode);
  const takeoffProgress = useAiAssistantStore((s) => s.takeoffProgress);
  const close = useAiAssistantStore((s) => s.close);
  const clear = useAiAssistantStore((s) => s.clear);

  const aiProvider = useSettingsStore((s) => s.aiProvider) ?? 'gemini';
  const setAiProvider = useSettingsStore((s) => s.setAiProvider);
  const geminiModel = useSettingsStore((s) => s.geminiModel);
  const setGeminiModel = useSettingsStore((s) => s.setGeminiModel);
  const geminiThinkingLevel = useSettingsStore((s) => s.geminiThinkingLevel);
  const setGeminiThinkingLevel = useSettingsStore((s) => s.setGeminiThinkingLevel);

  // Live status header pills
  const conn = useConnectionStore((s) => s.connectionState);
  const flight = useTelemetryStore((s) => s.flight);
  const battery = useTelemetryStore((s) => s.battery);
  const sitlRunning = useArduPilotSitlStore((s) => s.isRunning);
  const sitlStarting = useArduPilotSitlStore((s) => s.isStarting);
  const px4Running = usePx4SitlStore((s) => s.isRunning);

  const [input, setInput] = useState('');
  const [gotoAltDraft, setGotoAltDraft] = useState('30');
  const [takeoffAltDraft, setTakeoffAltDraft] = useState('30');
  const [takeoffForceArm, setTakeoffForceArm] = useState(false);
  const [modeShouldArm, setModeShouldArm] = useState(false);
  const [modeForceArm, setModeForceArm] = useState(false);
  const [modeAltDraft, setModeAltDraft] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [hasKey, setHasKey] = useState(false);
  const [keyDraft, setKeyDraft] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [voiceElapsedMs, setVoiceElapsedMs] = useState(0);
  const [ttsEnabled, setTtsEnabled] = useState(() => isTtsSupported() && readBoolPref(TTS_STORAGE_KEY, true));
  const [voiceAutoSend, setVoiceAutoSend] = useState(() => readBoolPref(AUTO_SEND_STORAGE_KEY, true));
  const [micDevices, setMicDevices] = useState<Array<{ deviceId: string; label: string }>>([]);
  const [selectedMicId, setSelectedMicId] = useState<string>(() => {
    try {
      return localStorage.getItem(MIC_DEVICE_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [isSpeaking, setIsSpeaking] = useState(false);
  const cancelRef = useRef<{ cancelled: boolean } | null>(null);
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const lastSpokenMsgIdRef = useRef<string | null>(null);
  const lastSpokenCardIdRef = useRef<string | null>(null);
  const toggleVoiceRef = useRef<() => void>(() => {});
  const listEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Global keyboard shortcuts:
  // - Cmd/Ctrl + J: toggle AI Assistant drawer
  // - Cmd/Ctrl + Shift + M: toggle Push-to-Talk voice recording from anywhere
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        useAiAssistantStore.getState().toggle();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        if (!useAiAssistantStore.getState().isOpen) {
          useAiAssistantStore.getState().open();
        }
        toggleVoiceRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Cleanup active mic capture & TTS if drawer unmounts.
  useEffect(() => {
    return () => {
      recorderRef.current?.cancel();
      stopSpeaking();
    };
  }, []);

  // Load key presence when drawer opens or provider switches.
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    const service = aiProvider === 'claude' ? 'ai-claude' : 'ai-gemini';
    void window.electronAPI?.getApiKey?.(service).then((res) => {
      if (!active) return;
      setHasKey(!!res?.hasKey);
      if (!res?.hasKey) setShowSettings(true);
    }).catch(() => {});
    return () => { active = false; };
  }, [isOpen, aiProvider]);

  // Refresh available audio input devices whenever drawer/settings opens.
  useEffect(() => {
    if (!isOpen || !navigator.mediaDevices?.enumerateDevices) return;
    let active = true;
    const loadMics = () => {
      void navigator.mediaDevices.enumerateDevices()
        .then((list) => {
          if (!active) return;
          const inputs = list
            .filter((d) => d.kind === 'audioinput')
            .map((d, idx) => ({
              deviceId: d.deviceId,
              label: d.label || `麥克風 ${idx + 1}`,
            }));
          setMicDevices(inputs);
        })
        .catch(() => {});
    };
    loadMics();
    navigator.mediaDevices.addEventListener?.('devicechange', loadMics);
    return () => {
      active = false;
      navigator.mediaDevices.removeEventListener?.('devicechange', loadMics);
    };
  }, [isOpen, showSettings, isRecording]);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [isOpen]);

  useEffect(() => {
    if (pendingGoto) {
      setGotoAltDraft(String(pendingGoto.altitudeM));
    }
  }, [pendingGoto]);

  useEffect(() => {
    if (pendingTakeoff) {
      setTakeoffAltDraft(String(pendingTakeoff.altitudeM));
      setTakeoffForceArm(pendingTakeoff.forceArm);
    }
  }, [pendingTakeoff]);

  useEffect(() => {
    if (pendingMode) {
      setModeShouldArm(pendingMode.shouldArm);
      setModeForceArm(false);
      setModeAltDraft(pendingMode.altitudeM != null ? String(pendingMode.altitudeM) : '');
    }
  }, [pendingMode]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, activeTools, pendingGoto, pendingTakeoff, pendingMode, takeoffProgress, error, isBusy]);

  const handleSaveKey = useCallback(async () => {
    const trimmed = keyDraft.trim();
    if (!trimmed) return;
    setSavingKey(true);
    try {
      const service = aiProvider === 'claude' ? 'ai-claude' : 'ai-gemini';
      await window.electronAPI?.setApiKey?.(service, trimmed);
      setHasKey(true);
      setKeyDraft('');
      setShowSettings(false);
    } finally {
      setSavingKey(false);
    }
  }, [aiProvider, keyDraft]);

  const handleRemoveKey = useCallback(async () => {
    const service = aiProvider === 'claude' ? 'ai-claude' : 'ai-gemini';
    await window.electronAPI?.setApiKey?.(service, '');
    setHasKey(false);
  }, [aiProvider]);

  const handleStop = useCallback(() => {
    if (cancelRef.current) cancelRef.current.cancelled = true;
    recorderRef.current?.cancel();
    setIsRecording(false);
    setVoiceLevel(0);
    setVoiceElapsedMs(0);
    stopSpeaking();
    setIsSpeaking(false);
    const st = useAiAssistantStore.getState();
    if (st.pendingGoto) st.resolvePendingGoto({ action: 'cancel' });
    if (st.pendingTakeoff) st.resolvePendingTakeoff({ action: 'cancel' });
    if (st.pendingMode) st.resolvePendingMode({ action: 'cancel' });
    st.setTakeoffProgress(null);
    st.setBusy(false);
    st.setActiveTools([]);
  }, []);

  const handleToggleTts = useCallback(() => {
    if (!isTtsSupported()) return;
    setTtsEnabled((prev) => {
      const next = !prev;
      writeBoolPref(TTS_STORAGE_KEY, next);
      if (!next) {
        stopSpeaking();
        setIsSpeaking(false);
      }
      return next;
    });
  }, []);

  const handleToggleAutoSend = useCallback((next: boolean) => {
    setVoiceAutoSend(next);
    writeBoolPref(AUTO_SEND_STORAGE_KEY, next);
  }, []);

  const sendPrompt = useCallback(async (rawText: string) => {
    const text = rawText.trim();
    if (!text) return;
    const st = useAiAssistantStore.getState();
    if (st.isBusy) return;

    if (!hasKey) {
      setShowSettings(true);
      st.setError(
        aiProvider === 'claude'
          ? '請先設定 Claude API Key 後再開始提問。'
          : '請先設定 Gemini API Key 後再開始提問。',
      );
      return;
    }

    const token = { cancelled: false };
    cancelRef.current = token;
    st.setError(null);
    st.setActiveTools([]);
    st.addMessage({ role: 'user', content: text });
    st.setBusy(true);
    setInput('');

    const systemPrompt = `${SYSTEM_BASE}\n\n${formatLiveStatusBrief(buildLiveStatusSnapshot())}`;

    try {
      if (aiProvider === 'claude') {
        const call = window.electronAPI?.logAiClaudeTool;
        if (!call) {
          st.setError('Claude API proxy 不可用');
          return;
        }
        const claudeMsgs: Array<{ role: 'user' | 'assistant'; content: string | Array<Record<string, unknown>> }> =
          useAiAssistantStore.getState().messages.map((m) => ({ role: m.role, content: m.content }));
        const toolsRun: AiToolBadge[] = [];
        for (let iter = 0; iter < 8; iter++) {
          if (token.cancelled) return;
          const res = await call({ system: systemPrompt, messages: claudeMsgs, tools: CLAUDE_TOOL_DEFS });
          if (token.cancelled) return;
          if (!res.success || !res.content) {
            st.setError(res.error ?? 'Claude 請求失敗');
            return;
          }
          const blocks = res.content as Array<Record<string, unknown>>;
          if (res.stop_reason === 'tool_use') {
            claudeMsgs.push({ role: 'assistant', content: blocks });
            const results: Array<Record<string, unknown>> = [];
            for (const b of blocks) {
              if (b.type !== 'tool_use') continue;
              const name = String(b.name);
              const idx = toolsRun.length;
              toolsRun.push({ name, status: 'running' });
              st.setActiveTools([...toolsRun]);
              let out: unknown;
              let ok = true;
              try {
                out = await runAiTool(name, b.input);
              } catch (err) {
                ok = false;
                out = { error: err instanceof Error ? err.message : String(err) };
              }
              toolsRun[idx] = { name, status: ok ? 'ok' : 'error' };
              st.setActiveTools([...toolsRun]);
              results.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(out) });
            }
            claudeMsgs.push({ role: 'user', content: results });
            continue;
          }
          const reply = blocks
            .filter((b) => b.type === 'text')
            .map((b) => String(b.text ?? ''))
            .join('');
          st.addMessage({ role: 'assistant', content: reply || '（無文字回覆）', tools: toolsRun, model: 'Claude' });
          return;
        }
        st.setError('已達到工具查詢上限 (8 輪)');
        return;
      }

      // Gemini 4 series (default) with SSE streaming, full tool calling & thoughtSignature preservation
      const call = window.electronAPI?.logAiGeminiTool;
      if (!call) {
        st.setError('Gemini API proxy 不可用');
        return;
      }
      const streamId = `gem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const modelLabel = geminiModelDisplayName(geminiModel);
      let streamingMsgId: string | null = null;
      let streamedText = '';
      const hasChunkListener = typeof window.electronAPI?.onLogAiGeminiToolChunk === 'function';
      const unsubChunk = hasChunkListener
        ? window.electronAPI.onLogAiGeminiToolChunk((payload) => {
            if (token.cancelled || payload.streamId !== streamId || !payload.text) return;
            streamedText += payload.text;
            const store = useAiAssistantStore.getState();
            if (!streamingMsgId) {
              streamingMsgId = store.addMessage({
                role: 'assistant',
                content: streamedText,
                model: modelLabel,
              });
            } else {
              store.updateMessage(streamingMsgId, { content: streamedText });
            }
          })
        : undefined;

      let res: Awaited<ReturnType<typeof runGeminiChat>>;
      try {
        res = await runGeminiChat({
          system: systemPrompt,
          contents: useAiAssistantStore.getState().geminiContents,
          userText: text,
          tools: ASSISTANT_TOOL_DEFS,
          executeTool: (name, args) => runAiTool(name, args),
          call: (body) =>
            token.cancelled ? Promise.resolve({ success: false, error: '已停止' }) : call(body),
          model: geminiModel,
          thinkingLevel: geminiThinkingLevel,
          streamId: hasChunkListener ? streamId : undefined,
          onToolUpdate: (tools) => {
            if (!token.cancelled) useAiAssistantStore.getState().setActiveTools(tools);
          },
          isCancelled: () => token.cancelled,
        });
      } finally {
        unsubChunk?.();
      }

      if (token.cancelled) return;
      if (res.error && !res.text) {
        st.setError(res.error);
        return;
      }
      st.setGeminiContents(res.contents);
      const finalText = res.text || streamedText || '（無文字回覆）';
      if (streamingMsgId) {
        st.updateMessage(streamingMsgId, {
          content: finalText,
          tools: res.executedTools,
          model: modelLabel,
        });
      } else {
        st.addMessage({
          role: 'assistant',
          content: finalText,
          tools: res.executedTools,
          model: modelLabel,
        });
      }
    } finally {
      if (!token.cancelled) {
        const cur = useAiAssistantStore.getState();
        cur.setBusy(false);
        cur.setActiveTools([]);
      }
    }
  }, [aiProvider, geminiModel, geminiThinkingLevel, hasKey]);

  const transcribeClip = useCallback(async (clip: RecordedAudioClip | null, recError?: string) => {
    setIsRecording(false);
    setVoiceLevel(0);
    setVoiceElapsedMs(0);
    const st = useAiAssistantStore.getState();
    if (recError) {
      st.setError(recError);
      return;
    }
    if (!clip) {
      st.setError('錄音時間太短或未收到聲音，請再說一次。'); // i18n-exempt
      return;
    }
    if (clip.peak !== null && clip.peak < 0.002) {
      const devName = clip.deviceLabel || '系統預設麥克風';
      st.setError(`麥克風「${devName}」收音為靜音（peak=${clip.peak.toFixed(4)}），請到右上角設定切換輸入裝置或確認權限。`); // i18n-exempt
      return;
    }
    const transcribe = window.electronAPI?.aiTranscribeAudio;
    if (!transcribe) {
      st.setError('語音辨識介面不可用。'); // i18n-exempt
      return;
    }
    setIsTranscribing(true);
    st.setError(null);
    try {
      const res = await transcribe({
        audioBase64: clip.audioBase64,
        mimeType: clip.mimeType,
        model: aiProvider === 'gemini' ? geminiModel : 'gemini-4-hydrogen',
      });
      if (!res.success) {
        st.setError(res.error ?? '語音辨識失敗'); // i18n-exempt
        return;
      }
      const text = (res.text ?? '').trim();
      if (!text) {
        st.setError('未能辨識出語音內容，請靠近麥克風再試一次。'); // i18n-exempt
        return;
      }
      if (voiceAutoSend) {
        void sendPrompt(text);
      } else {
        setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
        setTimeout(() => inputRef.current?.focus(), 30);
      }
    } catch (err) {
      st.setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsTranscribing(false);
    }
  }, [aiProvider, geminiModel, sendPrompt, voiceAutoSend]);

  const handleToggleVoice = useCallback(async () => {
    if (isTranscribing) return;
    const st = useAiAssistantStore.getState();
    if (isRecording) {
      const rec = recorderRef.current;
      if (!rec) {
        setIsRecording(false);
        return;
      }
      try {
        const clip = await rec.stop();
        await transcribeClip(clip);
      } catch (err) {
        setIsRecording(false);
        setVoiceLevel(0);
        setVoiceElapsedMs(0);
        st.setError(err instanceof Error ? err.message : String(err));
      }
      return;
    }
    if (st.isBusy) return;
    stopSpeaking();
    setIsSpeaking(false);
    st.setError(null);
    const rec = recorderRef.current ?? new VoiceRecorder();
    recorderRef.current = rec;
    try {
      setVoiceElapsedMs(0);
      setVoiceLevel(0);
      await rec.start({
        deviceId: selectedMicId || null,
        onLevel: setVoiceLevel,
        onElapsedMs: setVoiceElapsedMs,
        onAutoStop: (clip, err) => {
          void transcribeClip(clip, err);
        },
      });
      setIsRecording(true);
    } catch (err) {
      setIsRecording(false);
      st.setError(err instanceof Error ? err.message : String(err));
    }
  }, [isRecording, isTranscribing, selectedMicId, transcribeClip]);

  const handleCancelVoice = useCallback(() => {
    recorderRef.current?.cancel();
    setIsRecording(false);
    setVoiceLevel(0);
    setVoiceElapsedMs(0);
  }, []);

  toggleVoiceRef.current = () => {
    void handleToggleVoice();
  };

  // Speak new assistant messages aloud when TTS readback is enabled.
  useEffect(() => {
    if (!ttsEnabled || messages.length === 0) return;
    const last = messages[messages.length - 1]!;
    if (last.role !== 'assistant' || last.id === lastSpokenMsgIdRef.current) return;
    lastSpokenMsgIdRef.current = last.id;
    setIsSpeaking(true);
    const started = speakText(last.content, () => setIsSpeaking(false));
    if (!started) setIsSpeaking(false);
  }, [messages, ttsEnabled]);

  // Speak a brief safety alert whenever a confirmation card pops up.
  useEffect(() => {
    if (!ttsEnabled) return;
    if (pendingTakeoff && pendingTakeoff.id !== lastSpokenCardIdRef.current) {
      lastSpokenCardIdRef.current = pendingTakeoff.id;
      setIsSpeaking(true);
      const ok = speakText(`請在畫面確認，自動起飛至 ${pendingTakeoff.altitudeM} 公尺`, () => setIsSpeaking(false));
      if (!ok) setIsSpeaking(false);
      return;
    }
    if (pendingGoto && pendingGoto.id !== lastSpokenCardIdRef.current) {
      lastSpokenCardIdRef.current = pendingGoto.id;
      setIsSpeaking(true);
      const ok = speakText(`請在畫面確認，導航前往 ${pendingGoto.name}，高度 ${pendingGoto.altitudeM} 公尺`, () => setIsSpeaking(false));
      if (!ok) setIsSpeaking(false);
      return;
    }
    if (pendingMode && pendingMode.id !== lastSpokenCardIdRef.current) {
      lastSpokenCardIdRef.current = pendingMode.id;
      setIsSpeaking(true);
      const ok = speakText(`請在畫面確認，切換飛行模式至 ${pendingMode.modeName}`, () => setIsSpeaking(false));
      if (!ok) setIsSpeaking(false);
    }
  }, [pendingGoto, pendingMode, pendingTakeoff, ttsEnabled]);

  if (!isOpen) return null;

  const isSitl = sitlRunning || sitlStarting || px4Running;
  const statusLabel = conn.isConnected
    ? `${isSitl ? 'SITL' : '實機'} · ${flight.mode || '已連線'}${flight.armed ? ' · ARM' : ''}${battery.voltage > 0 ? ` · ${battery.voltage.toFixed(1)}V` : ''}`
    : isSitl
      ? (sitlStarting ? 'SITL 啟動中…' : 'SITL 執行中（等待 MAVLink）')
      : '未連線（仍可隨時提問）';
  const statusTone = conn.isConnected
    ? flight.armed
      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
      : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
    : isSitl
      ? 'bg-sky-500/15 text-sky-300 border-sky-500/35'
      : 'bg-surface-raised text-content-tertiary border-subtle';

  const activeModelLabel = aiProvider === 'claude' ? 'Claude' : geminiModelDisplayName(geminiModel);
  const isPresetGemini = GEMINI_4_MODELS.some((m) => m.id === geminiModel);

  return (
    <aside
      aria-label="AI 飛控助理" // i18n-exempt
      className="fixed top-0 right-0 bottom-0 z-[1500] w-[min(440px,100vw)] bg-surface-solid/95 backdrop-blur-xl border-l border-subtle shadow-2xl flex flex-col"
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-subtle flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0 flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-sky-500/15 border border-sky-500/30 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-sky-400" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              {/* i18n-exempt */}
              <span className="text-sm font-semibold text-content truncate">AI 飛控助理</span>
              <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-mono truncate">
                {activeModelLabel}
              </span>
            </div>
            <div className={`mt-0.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] ${statusTone}`}>
              <span className="w-1.5 h-1.5 rounded-full bg-current" />
              <span className="truncate">{statusLabel}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {isTtsSupported() && (
            <button
              type="button"
              onClick={handleToggleTts}
              title={ttsEnabled ? '語音播報已開啟（點擊靜音）' : '語音播報已關閉（點擊開啟）'} // i18n-exempt
              className={`p-1.5 rounded-lg transition-colors ${
                ttsEnabled
                  ? isSpeaking
                    ? 'bg-emerald-500/25 text-emerald-300 animate-pulse'
                    : 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                  : 'text-content-tertiary hover:text-content hover:bg-surface-raised'
              }`}
            >
              {ttsEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            title="AI 模型與 API Key 設定" // i18n-exempt
            className={`p-1.5 rounded-lg transition-colors ${
              showSettings ? 'bg-sky-500/20 text-sky-300' : 'text-content-tertiary hover:text-content hover:bg-surface-raised'
            }`}
          >
            <Settings2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={clear}
            disabled={isBusy || messages.length === 0}
            title="清除對話" // i18n-exempt
            className="p-1.5 rounded-lg text-content-tertiary hover:text-content hover:bg-surface-raised disabled:opacity-40 transition-colors"
          >
            <Trash2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={close}
            title="關閉 (Cmd/Ctrl+J)" // i18n-exempt
            className="p-1.5 rounded-lg text-content-tertiary hover:text-content hover:bg-surface-raised transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Inline Settings Panel */}
      {showSettings && (
        <div className="px-3.5 py-3 border-b border-subtle bg-surface/80 space-y-2.5 shrink-0">
          <div className="flex items-center gap-1.5">
            {([
              { id: 'gemini' as const, label: 'Gemini 4' }, // i18n-exempt
              { id: 'claude' as const, label: 'Claude' }, // i18n-exempt
            ]).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setAiProvider(p.id)}
                className={`px-2.5 py-1 rounded-md border text-xs font-medium transition-colors ${
                  aiProvider === p.id
                    ? 'border-sky-500/60 bg-sky-500/15 text-sky-300'
                    : 'border-subtle bg-surface-input text-content-secondary hover:text-content'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {aiProvider === 'gemini' && (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-1.5">
                {GEMINI_4_MODELS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setGeminiModel(m.id)}
                    className={`px-2 py-1.5 rounded-md border text-left transition-colors ${
                      geminiModel === m.id
                        ? 'border-sky-500/60 bg-sky-500/15 text-content'
                        : 'border-subtle bg-surface-input text-content-secondary hover:text-content'
                    }`}
                  >
                    <div className="text-[11px] font-medium truncate">{m.label}</div>
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={isPresetGemini ? '' : geminiModel}
                  onChange={(e) => setGeminiModel(e.target.value.trim() || 'gemini-4-neon')}
                  placeholder={isPresetGemini ? `自訂模型 ID（目前 ${geminiModel}）` : 'gemini-4-neon'} // i18n-exempt
                  className="flex-1 bg-surface-input border border-subtle rounded-md px-2 py-1 text-[11px] font-mono text-content placeholder-content-tertiary focus:outline-none focus:border-sky-500/50"
                />
                <select
                  value={geminiThinkingLevel}
                  onChange={(e) => setGeminiThinkingLevel(e.target.value as GeminiThinkingLevel)}
                  title="Thinking Level" // i18n-exempt
                  className="bg-surface-input border border-subtle rounded-md px-1.5 py-1 text-[11px] text-content focus:outline-none focus:border-sky-500/50"
                >
                  {GEMINI_THINKING_LEVELS.map((lvl) => (
                    <option key={lvl.value} value={lvl.value}>{lvl.label}</option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {hasKey ? (
            <div className="flex items-center justify-between gap-2 rounded-md bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-1.5 text-[11px]">
              <span className="text-emerald-300 flex items-center gap-1.5">
                <Check className="w-3.5 h-3.5" />
                {/* i18n-exempt */}
                {aiProvider === 'claude' ? 'Claude' : 'Gemini'} API Key 已設定
              </span>
              <button
                type="button"
                onClick={() => void handleRemoveKey()}
                className="text-rose-300 hover:text-rose-200"
              >
                {/* i18n-exempt */}
                移除
              </button>
            </div>
          ) : (
            <div className="flex gap-1.5">
              <input
                type="password"
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleSaveKey();
                }}
                placeholder={aiProvider === 'claude' ? '貼上 Claude API Key…' : '貼上 Gemini API Key…'} // i18n-exempt
                className="flex-1 bg-surface-input border border-subtle rounded-md px-2.5 py-1.5 text-xs text-content placeholder-content-tertiary focus:outline-none focus:border-sky-500/50"
              />
              <button
                type="button"
                onClick={() => void handleSaveKey()}
                disabled={!keyDraft.trim() || savingKey}
                className="px-3 py-1.5 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium disabled:opacity-40"
              >
                {/* i18n-exempt */}
                {savingKey ? '儲存中' : '儲存'}
              </button>
            </div>
          )}

          <div className="pt-1.5 border-t border-subtle/60 space-y-2 text-[11px] text-content-secondary">
            {micDevices.length > 0 && (
              <div className="flex items-center gap-2">
                <label className="shrink-0 text-[10px] text-content-tertiary">
                  {/* i18n-exempt */}
                  麥克風
                </label>
                <select
                  value={selectedMicId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedMicId(id);
                    try {
                      localStorage.setItem(MIC_DEVICE_STORAGE_KEY, id);
                    } catch {
                      // ignore
                    }
                  }}
                  className="flex-1 min-w-0 bg-surface-input border border-subtle rounded-md px-2 py-1 text-[11px] text-content focus:outline-none focus:border-sky-500/50"
                >
                  {/* i18n-exempt */}
                  <option value="">系統預設麥克風</option>
                  {micDevices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={voiceAutoSend}
                  onChange={(e) => handleToggleAutoSend(e.target.checked)}
                  className="rounded border-subtle accent-sky-500"
                />
                {/* i18n-exempt */}
                <span>語音辨識後自動送出</span>
              </label>
              <span className="text-[10px] font-mono text-content-tertiary">
                {/* i18n-exempt */}
                PTT: Cmd/Ctrl+Shift+M
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3 min-h-0">
        {messages.length === 0 && !isBusy && (
          <div className="py-4 space-y-4">
            <div className="flex items-start gap-2.5 rounded-xl border border-subtle bg-surface/60 p-3">
              <Bot className="w-5 h-5 text-sky-400 shrink-0 mt-0.5" />
              <div className="text-xs text-content-secondary leading-relaxed">
                {/* i18n-exempt */}
                任何畫面按 <kbd className="px-1 py-0.5 rounded bg-surface-raised border border-subtle font-mono text-[10px]">Cmd/Ctrl+J</kbd> 都能呼叫我。我可以即時讀取 SITL 或實機的遙測狀態、警告訊息、參數與任務規劃，也可以回答一般飛控問題。
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-content-tertiary">
                {/* i18n-exempt */}
                快速提問
              </div>
              <div className="flex flex-col gap-1.5">
                {QUICK_PROMPTS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => void sendPrompt(q)}
                    className="text-left px-3 py-2 rounded-lg border border-subtle bg-surface/70 hover:bg-surface-raised hover:border-sky-500/40 text-xs text-content transition-colors"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {messages.map((m) => (
          <div key={m.id} className={`flex flex-col gap-1 ${m.role === 'user' ? 'items-end' : 'items-start'}`}>
            {m.tools && m.tools.length > 0 && (
              <div className="flex flex-wrap gap-1 max-w-[95%]">
                {m.tools.map((tool, i) => (
                  <span
                    key={`${tool.name}-${i}`}
                    title={tool.summary}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                      tool.status === 'error'
                        ? 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                        : 'bg-sky-500/10 border-sky-500/25 text-sky-300'
                    }`}
                  >
                    {tool.status === 'ok' ? '✓' : '!'}{' '}
                    {tool.name}
                  </span>
                ))}
              </div>
            )}
            <div
              className={`max-w-[95%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed whitespace-pre-wrap break-words ${
                m.role === 'user'
                  ? 'bg-sky-600 text-white rounded-br-md'
                  : 'bg-surface border border-subtle text-content rounded-bl-md'
              }`}
            >
              {m.content}
            </div>
          </div>
        ))}

        {isBusy && (
          <div className="flex flex-col items-start gap-1.5">
            {activeTools.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {activeTools.map((tool, i) => (
                  <span
                    key={`${tool.name}-${i}`}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono border bg-sky-500/10 border-sky-500/25 text-sky-300"
                  >
                    {tool.status === 'running' ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                    ) : tool.status === 'ok' ? (
                      '✓'
                    ) : (
                      '!'
                    )}
                    {tool.name}
                  </span>
                ))}
              </div>
            )}
            <div className="inline-flex items-center gap-2 rounded-2xl rounded-bl-md bg-surface border border-subtle px-3 py-2 text-xs text-content-secondary">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
              {/* i18n-exempt */}
              <span>
                {takeoffProgress
                  ? takeoffProgress
                  : activeTools.some((t) => t.status === 'running')
                    ? '正在執行工具…'
                    : '思考中…'}
              </span>
            </div>
          </div>
        )}

        {pendingTakeoff && (() => {
          const liveMavlink = !!conn.isConnected && conn.protocol === 'mavlink';
          const parsedAlt = Number(takeoffAltDraft);
          const validAlt = Number.isFinite(parsedAlt) && parsedAlt >= 2 && parsedAlt <= 500
            ? Math.round(parsedAlt)
            : pendingTakeoff.altitudeM;
          const isHighAlt = validAlt > 120;
          const classLabel =
            pendingTakeoff.vehicleClass === 'plane'
              ? '定翼機（起飛後盤旋）'
              : pendingTakeoff.vehicleClass === 'vtol'
                ? 'VTOL 垂直起降'
                : '旋翼機（垂直起飛懸停）';
          const dynamicSummary = buildTakeoffProcedureSummary(
            pendingTakeoff.vehicleClass,
            pendingTakeoff.firmware,
            validAlt,
            pendingTakeoff.isSitl,
          );
          return (
            <div className="rounded-xl border border-amber-500/55 bg-slate-950/90 p-3 space-y-2.5 shadow-lg">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 rounded-lg bg-amber-500/20 border border-amber-400/40 flex items-center justify-center shrink-0">
                    <PlaneTakeoff className="w-4 h-4 text-amber-300" />
                  </div>
                  <div className="min-w-0">
                    {/* i18n-exempt */}
                    <div className="text-xs font-semibold text-amber-200 truncate">
                      確認自動起飛至 {validAlt} m
                    </div>
                    <div className="text-[10px] text-content-tertiary truncate">
                      {/* i18n-exempt */}
                      {pendingTakeoff.isSitl ? 'SITL 模擬' : '實機'} · {classLabel} · {(pendingTakeoff.firmware ?? 'ardupilot').toUpperCase()}
                    </div>
                  </div>
                </div>
              </div>

              {pendingTakeoff.reason && (
                <div className="text-[11px] text-content-secondary leading-snug">{pendingTakeoff.reason}</div>
              )}

              <div className="rounded-lg bg-surface/80 border border-subtle px-2.5 py-1.5 text-[11px] text-content-secondary leading-relaxed">
                {dynamicSummary}
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <label className="text-[11px] text-content-secondary shrink-0">
                    {/* i18n-exempt */}
                    起飛高度 (m)
                  </label>
                  <input
                    type="number"
                    min={2}
                    max={500}
                    step={5}
                    value={takeoffAltDraft}
                    onChange={(e) => setTakeoffAltDraft(e.target.value)}
                    className="w-24 rounded-md bg-surface-input border border-subtle px-2 py-1 text-xs font-mono text-content focus:outline-none focus:border-amber-400"
                  />
                </div>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-content-tertiary cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={takeoffForceArm}
                    onChange={(e) => setTakeoffForceArm(e.target.checked)}
                    className="rounded border-subtle accent-amber-500"
                  />
                  {/* i18n-exempt */}
                  <span>Force Arm</span>
                </label>
              </div>

              {pendingTakeoff.alreadyAirborne && (
                <div className="flex items-center gap-1.5 rounded-md bg-amber-500/15 border border-amber-500/35 px-2 py-1 text-[11px] text-amber-200">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                  {/* i18n-exempt */}
                  <span>載具似乎已在空中（目前相對高度 {pendingTakeoff.currentRelAltM} m），若要改變高度或前往位置建議使用導航功能。</span>
                </div>
              )}

              {isHighAlt && (
                <div className="flex items-center gap-1.5 rounded-md bg-rose-500/15 border border-rose-500/35 px-2 py-1 text-[11px] text-rose-200">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                  {/* i18n-exempt */}
                  <span>目標高度超過 120 m（{validAlt} m），請確認當地法規、空域與電量安全！</span>
                </div>
              )}

              {!pendingTakeoff.isSitl && (
                <div className="flex items-center gap-1.5 rounded-md bg-rose-500/10 border border-rose-500/30 px-2 py-1 text-[11px] text-rose-200">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                  {/* i18n-exempt */}
                  <span>實機起飛警告：按下確認後螺旋槳將自動啟動並起飛，請確認周圍淨空且可隨時以遙控器接管！</span>
                </div>
              )}

              {!liveMavlink && (
                <div className="text-[11px] text-rose-300">
                  {/* i18n-exempt */}
                  目前未連線 MAVLink 載具，無法起飛。
                </div>
              )}

              <div className="flex items-center gap-1.5 pt-0.5">
                <button
                  type="button"
                  disabled={!liveMavlink}
                  onClick={() => resolvePendingTakeoff({ action: 'takeoff', altitudeM: validAlt, forceArm: takeoffForceArm })}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors"
                >
                  <PlaneTakeoff className="w-3.5 h-3.5" />
                  {/* i18n-exempt */}
                  確認自動解鎖並起飛 ({validAlt}m)
                </button>
                <button
                  type="button"
                  onClick={() => resolvePendingTakeoff({ action: 'cancel' })}
                  className="px-3 py-1.5 rounded-lg bg-surface-input hover:bg-surface-raised border border-subtle text-content-secondary text-xs transition-colors"
                >
                  {/* i18n-exempt */}
                  取消
                </button>
              </div>
            </div>
          );
        })()}

        {pendingMode && (() => {
          const liveMavlink = !!conn.isConnected && conn.protocol === 'mavlink';
          const liveArmed = liveMavlink && !!flight.armed;
          const parsedAlt = modeAltDraft.trim() ? Number(modeAltDraft) : undefined;
          const validAlt =
            parsedAlt !== undefined && Number.isFinite(parsedAlt) && parsedAlt >= 2 && parsedAlt <= 500
              ? Math.round(parsedAlt)
              : undefined;
          const accentBorder = pendingMode.isTakeoffMode ? 'border-amber-500/55' : 'border-violet-500/55';
          const accentBadge = pendingMode.isTakeoffMode
            ? 'bg-amber-500/20 border-amber-400/40 text-amber-300'
            : 'bg-violet-500/20 border-violet-400/40 text-violet-300';
          const accentTitle = pendingMode.isTakeoffMode ? 'text-amber-200' : 'text-violet-200';
          const accentBtn = pendingMode.isTakeoffMode
            ? 'bg-amber-600 hover:bg-amber-500'
            : 'bg-violet-600 hover:bg-violet-500';
          return (
            <div className={`rounded-xl border ${accentBorder} bg-slate-950/90 p-3 space-y-2.5 shadow-lg`}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${accentBadge}`}>
                    {pendingMode.isTakeoffMode ? (
                      <PlaneTakeoff className="w-4 h-4" />
                    ) : (
                      <SlidersHorizontal className="w-4 h-4" />
                    )}
                  </div>
                  <div className="min-w-0">
                    {/* i18n-exempt */}
                    <div className={`text-xs font-semibold truncate ${accentTitle}`}>
                      確認切換飛行模式：{pendingMode.currentMode} → {pendingMode.modeName}
                    </div>
                    <div className="text-[10px] text-content-tertiary truncate">
                      {/* i18n-exempt */}
                      {pendingMode.isSitl ? 'SITL 模擬' : '實機'} · {pendingMode.vehicleClass.toUpperCase()} · {(pendingMode.firmware ?? 'ardupilot').toUpperCase()} · {liveArmed ? '已解鎖 (ARMED)' : '未解鎖 (DISARMED)'}
                    </div>
                  </div>
                </div>
              </div>

              {pendingMode.reason && (
                <div className="text-[11px] text-content-secondary leading-snug">{pendingMode.reason}</div>
              )}

              {pendingMode.isTakeoffMode && (
                <div className="flex items-center gap-2">
                  <label className="text-[11px] text-content-secondary shrink-0">
                    {/* i18n-exempt */}
                    起飛目標高度（選填 m）
                  </label>
                  <input
                    type="number"
                    min={2}
                    max={500}
                    step={5}
                    placeholder="沿用飛控設定" // i18n-exempt
                    value={modeAltDraft}
                    onChange={(e) => setModeAltDraft(e.target.value)}
                    className="w-28 rounded-md bg-surface-input border border-subtle px-2 py-1 text-xs font-mono text-content focus:outline-none focus:border-amber-400"
                  />
                </div>
              )}

              {!liveArmed && (
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-content-secondary cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={modeShouldArm}
                      onChange={(e) => setModeShouldArm(e.target.checked)}
                      className="rounded border-subtle accent-amber-500"
                    />
                    {/* i18n-exempt */}
                    <span>切換後同時自動解鎖（Arm）</span>
                  </label>
                  {modeShouldArm && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-content-tertiary cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={modeForceArm}
                        onChange={(e) => setModeForceArm(e.target.checked)}
                        className="rounded border-subtle accent-amber-500"
                      />
                      {/* i18n-exempt */}
                      <span>Force Arm</span>
                    </label>
                  )}
                </div>
              )}

              {!pendingMode.isSitl && (pendingMode.isTakeoffMode || modeShouldArm) && (
                <div className="flex items-center gap-1.5 rounded-md bg-rose-500/10 border border-rose-500/30 px-2 py-1 text-[11px] text-rose-200">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                  {/* i18n-exempt */}
                  <span>實機安全警告：切換起飛模式或自動解鎖可能立即啟動推進系統，請確認周圍淨空！</span>
                </div>
              )}

              {!liveMavlink && (
                <div className="text-[11px] text-rose-300">
                  {/* i18n-exempt */}
                  目前未連線 MAVLink 載具，無法切換模式。
                </div>
              )}

              <div className="flex items-center gap-1.5 pt-0.5">
                <button
                  type="button"
                  disabled={!liveMavlink}
                  onClick={() =>
                    resolvePendingMode({
                      action: 'switch',
                      shouldArm: !liveArmed && modeShouldArm,
                      forceArm: modeForceArm,
                      ...(validAlt !== undefined ? { altitudeM: validAlt } : {}),
                    })
                  }
                  className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg ${accentBtn} disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors`}
                >
                  {pendingMode.isTakeoffMode ? (
                    <PlaneTakeoff className="w-3.5 h-3.5" />
                  ) : (
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                  )}
                  {/* i18n-exempt */}
                  確認切換至 {pendingMode.modeName}{!liveArmed && modeShouldArm ? ' 並解鎖' : ''}
                </button>
                <button
                  type="button"
                  onClick={() => resolvePendingMode({ action: 'cancel' })}
                  className="px-3 py-1.5 rounded-lg bg-surface-input hover:bg-surface-raised border border-subtle text-content-secondary text-xs transition-colors"
                >
                  {/* i18n-exempt */}
                  取消
                </button>
              </div>
            </div>
          );
        })()}

        {pendingGoto && (() => {
          const liveMavlink = !!conn.isConnected && conn.protocol === 'mavlink';
          const liveArmed = liveMavlink && !!flight.armed;
          const parsedAlt = Number(gotoAltDraft);
          const validAlt = Number.isFinite(parsedAlt) && parsedAlt >= 2 && parsedAlt <= 5000 ? parsedAlt : pendingGoto.altitudeM;
          const distText = pendingGoto.distanceM == null
            ? '距離未知（尚未 GPS 定位）'
            : pendingGoto.distanceM >= 1000
              ? `${(pendingGoto.distanceM / 1000).toFixed(2)} km`
              : `${pendingGoto.distanceM} m`;
          const isFar = pendingGoto.distanceM != null && pendingGoto.distanceM > 5000;
          return (
            <div className="rounded-xl border border-cyan-500/50 bg-slate-950/90 p-3 space-y-2.5 shadow-lg">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 rounded-lg bg-cyan-500/20 border border-cyan-400/40 flex items-center justify-center shrink-0">
                    <Navigation className="w-4 h-4 text-cyan-300" />
                  </div>
                  <div className="min-w-0">
                    {/* i18n-exempt */}
                    <div className="text-xs font-semibold text-cyan-200 truncate">確認導航目的地：{pendingGoto.name}</div>
                    <div className="text-[10px] font-mono text-content-tertiary truncate">
                      {pendingGoto.lat.toFixed(6)}, {pendingGoto.lng.toFixed(6)} · {distText}
                    </div>
                  </div>
                </div>
              </div>

              {pendingGoto.reason && (
                <div className="text-[11px] text-content-secondary leading-snug">{pendingGoto.reason}</div>
              )}

              <div className="flex items-center gap-2">
                <label className="text-[11px] text-content-secondary shrink-0">
                  {/* i18n-exempt */}
                  目標高度（相對起飛點 m）
                </label>
                <input
                  type="number"
                  min={2}
                  max={5000}
                  step={5}
                  value={gotoAltDraft}
                  onChange={(e) => setGotoAltDraft(e.target.value)}
                  className="w-24 rounded-md bg-surface-input border border-subtle px-2 py-1 text-xs font-mono text-content focus:outline-none focus:border-cyan-400"
                />
                {pendingGoto.speedMs ? (
                  <span className="text-[10px] text-content-tertiary font-mono">
                    {pendingGoto.speedMs} m/s
                  </span>
                ) : null}
              </div>

              {isFar && (
                <div className="flex items-center gap-1.5 rounded-md bg-rose-500/15 border border-rose-500/35 px-2 py-1 text-[11px] text-rose-200">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                  {/* i18n-exempt */}
                  <span>目標距離超過 5 公里（{distText}），請務必確認電量、無線電鏈路與空域安全！</span>
                </div>
              )}

              {!liveMavlink ? (
                <div className="text-[11px] text-amber-300">
                  {/* i18n-exempt */}
                  目前未連線 MAVLink 載具，可改加入任務規劃器。
                </div>
              ) : !liveArmed ? (
                <div className="text-[11px] text-amber-300">
                  {/* i18n-exempt */}
                  載具目前未解鎖（Disarmed），無法直接執行 Guided 飛行；請先解鎖起飛，或改加入任務規劃器。
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <button
                  type="button"
                  disabled={!liveArmed}
                  onClick={() => resolvePendingGoto({ action: 'fly', altitudeM: validAlt, speedMs: pendingGoto.speedMs })}
                  className="flex-1 min-w-[130px] inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-semibold transition-colors"
                >
                  <Navigation className="w-3.5 h-3.5" />
                  {/* i18n-exempt */}
                  確認導航飛往 (Guided)
                </button>
                <button
                  type="button"
                  onClick={() => resolvePendingGoto({ action: 'mission', altitudeM: validAlt })}
                  className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-surface-raised hover:bg-surface border border-subtle text-content text-xs font-medium transition-colors"
                >
                  <MapPin className="w-3.5 h-3.5 text-sky-400" />
                  {/* i18n-exempt */}
                  改加入任務
                </button>
                <button
                  type="button"
                  onClick={() => resolvePendingGoto({ action: 'cancel' })}
                  className="px-2.5 py-1.5 rounded-lg bg-surface-input hover:bg-surface-raised border border-subtle text-content-secondary text-xs transition-colors"
                >
                  {/* i18n-exempt */}
                  取消
                </button>
              </div>
            </div>
          );
        })()}

        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
            <div className="min-w-0 space-y-1.5">
              <div className="break-words">{error}</div>
              {error.includes('麥克風') && window.electronAPI?.openMicrophoneSettings && (
                <button
                  type="button"
                  onClick={() => void window.electronAPI?.openMicrophoneSettings?.()}
                  className="inline-flex items-center px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-400/40 text-[11px] text-rose-100 font-medium transition-colors"
                >
                  {/* i18n-exempt */}
                  開啟系統麥克風權限設定
                </button>
              )}
            </div>
          </div>
        )}
        <div ref={listEndRef} />
      </div>

      {/* Composer */}
      <div className="p-3 border-t border-subtle bg-surface/60 shrink-0 space-y-2">
        {(isRecording || isTranscribing) && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px]">
            <div className="flex items-center gap-2 min-w-0 flex-1">
              {isTranscribing ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400 shrink-0" />
                  {/* i18n-exempt */}
                  <span className="text-sky-200 truncate">正在辨識語音…</span>
                </>
              ) : (
                <>
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse shrink-0" />
                  {/* i18n-exempt */}
                  <span className="text-rose-200 font-medium shrink-0">
                    錄音中 {(voiceElapsedMs / 1000).toFixed(1)}s
                  </span>
                  <div className="flex-1 h-1.5 rounded-full bg-surface-input overflow-hidden">
                    <div
                      className="h-full bg-rose-400 transition-all duration-75"
                      style={{ width: `${Math.max(8, Math.round(voiceLevel * 100))}%` }}
                    />
                  </div>
                </>
              )}
            </div>
            {isRecording && (
              <button
                type="button"
                onClick={handleCancelVoice}
                className="text-[10px] text-content-tertiary hover:text-content shrink-0"
              >
                {/* i18n-exempt */}
                取消
              </button>
            )}
          </div>
        )}
        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            rows={2}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void sendPrompt(input);
              }
            }}
            placeholder="隨時提問，或按麥克風語音下令… (Enter 送出)" // i18n-exempt
            className="flex-1 resize-none rounded-xl bg-surface-input border border-subtle px-3 py-2 text-xs text-content placeholder-content-tertiary focus:outline-none focus:border-sky-500/60"
          />
          <button
            type="button"
            onClick={() => void handleToggleVoice()}
            disabled={isTranscribing || (isBusy && !isRecording)}
            title={isRecording ? '結束錄音並辨識 (Cmd/Ctrl+Shift+M)' : '點擊說話 (Cmd/Ctrl+Shift+M)'} // i18n-exempt
            className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 transition-colors disabled:opacity-40 ${
              isRecording
                ? 'bg-rose-600 hover:bg-rose-500 text-white animate-pulse'
                : 'bg-surface-raised hover:bg-surface border border-subtle text-content-secondary hover:text-content'
            }`}
          >
            {isTranscribing ? (
              <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
            ) : isRecording ? (
              <Square className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Mic className="w-4 h-4" />
            )}
          </button>
          {isBusy ? (
            <button
              type="button"
              onClick={handleStop}
              title="停止" // i18n-exempt
              className="h-10 w-10 rounded-xl bg-rose-600 hover:bg-rose-500 text-white flex items-center justify-center shrink-0 transition-colors"
            >
              <Square className="w-4 h-4 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void sendPrompt(input)}
              disabled={!input.trim() || isRecording || isTranscribing}
              title="送出" // i18n-exempt
              className="h-10 w-10 rounded-xl bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white flex items-center justify-center shrink-0 transition-colors"
            >
              <Send className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
