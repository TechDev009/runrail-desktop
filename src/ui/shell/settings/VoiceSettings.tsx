import { AudioLines } from "lucide-react"
import { useEffect, useState } from "react"
import { MAX_VOICE_WORD, MAX_VOICE_WORDS, VOICE_RATES, type VoicePrefs } from "../../../app/persist"
import { useWords } from "../../../app/platformWords"
import { get, set, setPrefs, toast, useApp } from "../../../app/store"
import { dictationAvailable, hostListens, readAloudAvailable, speak, startTalking, systemVoices, useVoice, voiceEngine, type SystemVoice } from "../../../app/voice"
import { getHost, toHostError, type ModelProgress, type VoiceDevice, type VoiceModel } from "../../../host"
import { Button, cx, Kbd, Segmented, Select, Spinner, Toggle } from "../../common"
import { Head, Row, Section } from "./shared"

const DICTATION_LANGUAGES = ["en-US", "en-GB", "en-AU", "en-IN", "es-ES", "es-MX", "fr-FR", "de-DE", "it-IT", "pt-BR", "pt-PT", "nl-NL", "sv-SE", "da-DK", "nb-NO", "fi-FI", "pl-PL", "tr-TR", "ru-RU", "uk-UA", "hi-IN", "ja-JP", "ko-KR", "zh-CN", "zh-TW", "yue-CN", "ar-SA", "he-IL", "th-TH", "vi-VN", "id-ID", "ms-MY"] as const

function languageName(tag: string): string {
  try {
    const names = new Intl.DisplayNames(["en"], { type: "language" })
    return tag === "yue-CN" ? "Cantonese (China mainland)" : (names.of(tag) ?? tag)
  } catch {
    return tag
  }
}

/** The system's voices; WebKit lists them only after a moment. */
function useSystemVoices(): readonly SystemVoice[] {
  const [voices, setVoices] = useState(systemVoices)
  useEffect(() => {
    if (!readAloudAvailable()) return
    const refresh = (): void => setVoices(systemVoices())
    speechSynthesis.addEventListener("voiceschanged", refresh)
    const timer = setTimeout(refresh, 300)
    return () => {
      speechSynthesis.removeEventListener("voiceschanged", refresh)
      clearTimeout(timer)
    }
  }, [])
  return voices
}

function MicrophoneRow({ value, onChange }: { readonly value: string | undefined; readonly onChange: (device: string | undefined) => void }) {
  const words = useWords()
  const [devices, setDevices] = useState<readonly VoiceDevice[] | undefined>()
  const [error, setError] = useState<string | undefined>()
  useEffect(() => {
    let live = true
    const read = (): void => {
      getHost()
        .voiceDevices()
        .then((list) => live && setDevices(list))
        .catch((caught: unknown) => live && setError(toHostError(caught).message))
    }
    read()
    // A microphone plugged in while Settings is open shows up when the window comes back.
    window.addEventListener("focus", read)
    return () => {
      live = false
      window.removeEventListener("focus", read)
    }
  }, [])
  const fallback = devices?.find((device) => device.default)
  const missing = value !== undefined && devices !== undefined && !devices.some((device) => device.id === value)
  return (
    <Row id="voice-microphone" label="Microphone" hint={error ?? (missing ? "That microphone is not connected; dictation uses the system's input until it is." : `Dictation listens on this input. The system's input is the one chosen in ${words.settingsApp} > Sound.`)}>
      <Select value={value ?? ""} onChange={(next) => onChange(next.length === 0 ? undefined : next)} label="Microphone" disabled={devices === undefined}>
        <option value="">System input{fallback === undefined ? "" : ` (${fallback.name})`}</option>
        {missing && <option value={value}>Not connected</option>}
        {devices?.map((device) => (
          <option key={device.id} value={device.id}>
            {device.name}
          </option>
        ))}
      </Select>
    </Row>
  )
}

function WordsRow({ words, onChange }: { readonly words: readonly string[]; readonly onChange: (words: readonly string[]) => void }) {
  const [draft, setDraft] = useState(words.join("\n"))
  useEffect(() => setDraft(words.join("\n")), [words])
  const save = (): void => {
    const next = [...new Set(draft.split("\n").map((word) => word.trim()).filter((word) => word.length > 0 && word.length <= MAX_VOICE_WORD))].slice(0, MAX_VOICE_WORDS)
    if (next.join("\n") !== words.join("\n")) onChange(next)
  }
  return (
    <div className="setting-block" data-setting="voice-words">
      <div>
        <div className="setting-label">Words to recognize</div>
        <div className="setting-hint">Names, products, and terms the recognizer should expect, one per line (up to {MAX_VOICE_WORDS}).</div>
      </div>
      <textarea className="textarea mono" rows={4} value={draft} placeholder={"Runrail\nKubernetes\nPriya"} spellCheck={false} onChange={(event) => setDraft(event.target.value)} onBlur={save} aria-label="Words to recognize" />
    </div>
  )
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1_000_000).toLocaleString("en-US")} MB`
}

/** Whisper models: download once, pick one, remove to free the space. */
function WhisperModels({ selected, onSelect }: { readonly selected: string | undefined; readonly onSelect: (model: string) => void }) {
  const [models, setModels] = useState<readonly VoiceModel[] | undefined>()
  const [progress, setProgress] = useState<Readonly<Record<string, ModelProgress>>>({})
  const [error, setError] = useState<string | undefined>()
  useEffect(() => {
    let live = true
    const host = getHost()
    const read = (): void => {
      host
        .voiceModels()
        .then((list) => live && setModels(list))
        .catch((caught: unknown) => live && setError(toHostError(caught).message))
    }
    read()
    const stop = host.onVoiceModel((update) => {
      if (!live) return
      setProgress((current) => ({ ...current, [update.id]: update }))
      if (update.state === "done" || update.state === "failed" || update.state === "cancelled") read()
      if (update.state === "failed") toast("error", `The model did not download: ${update.message ?? "unknown error"}`)
    })
    return () => {
      live = false
      stop()
    }
  }, [])
  // The first model downloaded becomes the one in use.
  useEffect(() => {
    if (models === undefined) return
    const usable = models.filter((model) => model.installed)
    if (usable.length > 0 && !usable.some((model) => model.id === selected)) onSelect(usable[0]?.id ?? "")
  }, [models, selected, onSelect])
  const run = (work: Promise<unknown>): void => {
    work.catch((caught: unknown) => toast("error", toHostError(caught).message))
  }
  return (
    <div className="setting-block" data-setting="voice-models">
      <div>
        <div className="setting-label">Whisper models</div>
        <div className="setting-hint">Downloaded once from Hugging Face (ggerganov/whisper.cpp) and checked against a fixed SHA-256 before use. Larger models are more accurate and slower; English models are better at English.</div>
      </div>
      {error !== undefined ? (
        <div className="setting-hint is-error">{error}</div>
      ) : models === undefined ? (
        <div className="pane-loading">
          <Spinner size={12} /> Reading models…
        </div>
      ) : (
        <ul className="model-list">
          {models.map((model) => {
            const update = progress[model.id]
            const downloading = model.downloading || update?.state === "downloading" || update?.state === "verifying"
            const share = update?.state === "downloading" && update.total !== undefined && update.total > 0 ? Math.min(1, (update.received ?? 0) / update.total) : undefined
            return (
              <li key={model.id} className={cx("model-row", selected === model.id && model.installed && "is-selected")}>
                <label className="model-pick">
                  <input type="radio" name="whisper-model" checked={selected === model.id && model.installed} disabled={!model.installed} onChange={() => onSelect(model.id)} />
                  <span className="model-name">{model.label}</span>
                  <span className="model-size">{megabytes(model.size)}</span>
                </label>
                {downloading ? (
                  <span className="model-progress">
                    <span className="progress-bar" aria-label={`Downloading ${model.label}`}>
                      <span className="progress-fill" style={{ width: `${String(Math.round((share ?? 0) * 100))}%` }} />
                    </span>
                    <span className="model-size">{update?.state === "verifying" ? "Checking…" : `${String(Math.round((share ?? 0) * 100))}%`}</span>
                    <Button size="sm" onClick={() => run(getHost().voiceModelCancel(model.id))}>
                      Cancel
                    </Button>
                  </span>
                ) : model.installed ? (
                  <Button size="sm" onClick={() => run(getHost().voiceModelRemove(model.id).then(setModels))}>
                    Remove
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => run(getHost().voiceModelDownload(model.id).then(() => setModels((list) => list?.map((item) => (item.id === model.id ? { ...item, downloading: true } : item)))))}>
                    Download
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export function VoiceSection() {
  const words = useWords()
  const voice = useApp((state) => state.prefs.voice)
  const platform = useApp((state) => state.platform)
  const engine = voiceEngine(voice.engine, platform)
  const speaking = useVoice((state) => state.speaking === "voice-sample")
  const voices = useSystemVoices()
  const setVoice = (patch: Partial<VoicePrefs>): void => setPrefs({ voice: { ...get().prefs.voice, ...patch } })
  const language = voice.language ?? navigator.language
  const base = language.split("-")[0]?.toLowerCase() ?? ""
  const matching = voices.filter((item) => item.lang.toLowerCase().startsWith(base)).sort((left, right) => left.name.localeCompare(right.name))
  const canDictate = dictationAvailable()
  const canRead = readAloudAvailable()
  const activeThread = useApp((state) => state.layout.activeThreadId)
  const native = hostListens()
  return (
    <div className="settings-page">
      <Head
        title="Voice"
        lead="Talk to the agent and hear its answers. Audio is never recorded or kept: it goes to the recognizer while you speak and is gone when the words are in the composer."
      />
      <Section title="Dictation">
        <Row
          id="voice-dictation"
          label="Dictation"
          hint={
            canDictate ? (
              <>
                A microphone beside the send button. <Kbd keys="mod+shift+m" /> starts and stops it; Escape stops it.{words.micPermission === undefined ? "" : ` ${words.micPermission}`}
              </>
            ) : (
              "This window has no speech recognition."
            )
          }
        >
          <Toggle label="Dictation" checked={voice.dictation && canDictate} disabled={!canDictate} onChange={(dictation) => setVoice({ dictation })} />
        </Row>
        {native && (
          <Row
            id="voice-engine"
            label="Recognition"
            hint={
              engine === "whisper"
                ? `Whisper runs on this ${words.computer} with a model you download once. Nothing leaves the ${words.computer}, and it works offline. The words appear when you stop speaking.`
                : "Apple's recognizer shows words as you speak. Depending on the language and your Mac, Apple may process the audio on its servers unless you keep it on this Mac below."
            }
          >
            {words.mac ? (
              <Segmented
                label="Recognition"
                value={voice.engine}
                onChange={(engine) => setVoice({ engine })}
                options={[
                  { value: "apple", label: "Apple" },
                  { value: "whisper", label: "Whisper" },
                ]}
              />
            ) : (
              <span className="setting-value">Whisper</span>
            )}
          </Row>
        )}
        {native && engine === "apple" && (
          <Row id="voice-on-device" label="Keep speech on this Mac" hint="macOS recognizes on this Mac only and works offline. Needs the language's on-device model, added under System Settings > Keyboard > Dictation.">
            <Toggle label="Keep speech on this Mac" checked={voice.onDevice} onChange={(onDevice) => setVoice({ onDevice })} />
          </Row>
        )}
        {native && engine === "whisper" && <WhisperModels selected={voice.model} onSelect={(model) => setVoice({ model })} />}
        <Row id="voice-language" label="Language" hint="The language you speak, for dictation and for reading answers aloud.">
          <Select value={voice.language ?? ""} onChange={(next) => setVoice(next.length === 0 ? { language: undefined } : { language: next })} label="Language">
            <option value="">Same as the system ({languageName(navigator.language)})</option>
            {DICTATION_LANGUAGES.map((tag) => (
              <option key={tag} value={tag}>
                {languageName(tag)}
              </option>
            ))}
          </Select>
        </Row>
        <Row id="voice-auto-send" label="Send when you stop talking" hint="Otherwise the words wait in the composer for you to read, change, and send.">
          <Toggle label="Send when you stop talking" checked={voice.autoSend} onChange={(autoSend) => setVoice({ autoSend })} />
        </Row>
        <Row id="voice-sounds" label="Listening tones" hint="A soft tone when listening starts and stops.">
          <Toggle label="Listening tones" checked={voice.sounds} onChange={(sounds) => setVoice({ sounds })} />
        </Row>
        {native ? (
          <MicrophoneRow value={voice.device} onChange={(device) => setVoice(device === undefined ? { device: undefined } : { device })} />
        ) : (
          <Row id="voice-microphone" label="Microphone" hint={`Dictation listens on the input chosen in ${words.settingsApp} > Sound.`}>
            <span className="setting-value">System input</span>
          </Row>
        )}
        {native && <WordsRow words={voice.words} onChange={(words) => setVoice({ words })} />}
      </Section>
      <Section title="Reading aloud">
        <Row id="voice-read-aloud" label="Read answers aloud" hint="Each finished answer in the thread on screen is read out. Any answer can be read from its Read aloud button.">
          <Toggle label="Read answers aloud" checked={voice.readAloud && canRead} disabled={!canRead} onChange={(readAloud) => setVoice({ readAloud })} />
        </Row>
        <Row id="voice-voice" label="Reading voice" hint={`Voices on this ${words.computer} for ${languageName(language)}.${words.moreVoices === undefined ? "" : ` ${words.moreVoices}`}`}>
          <Select value={voice.voiceId ?? ""} onChange={(next) => setVoice(next.length === 0 ? { voiceId: undefined } : { voiceId: next })} label="Reading voice" disabled={!canRead}>
            <option value="">System default</option>
            {voice.voiceId !== undefined && !matching.some((item) => item.id === voice.voiceId) && <option value={voice.voiceId}>{voices.find((item) => item.id === voice.voiceId)?.name ?? "A voice for another language"}</option>}
            {matching.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.lang})
              </option>
            ))}
          </Select>
        </Row>
        <Row id="voice-rate" label="Reading speed">
          <Button size="sm" disabled={!canRead} onClick={() => speak("This is how answers will sound when they are read aloud.", "voice-sample")}>
            {speaking ? "Playing…" : "Play a sample"}
          </Button>
          <Select value={voice.rate} onChange={(next) => setVoice({ rate: Number(next) })} label="Reading speed" disabled={!canRead}>
            {VOICE_RATES.map((rate) => (
              <option key={rate} value={rate}>
                {rate === 1 ? "Normal" : `${String(rate)}×`}
              </option>
            ))}
          </Select>
        </Row>
      </Section>
      <Section title="Talk mode">
        <Row
          id="voice-talk"
          label="Talk in a thread"
          hint={
            <>
              In a thread, <AudioLines size={12} className="inline-icon" /> beside the microphone goes back and forth by voice: speak, it sends when you pause, reads the answer, and listens again. Escape or the button ends it, and so does leaving the thread. Approvals still wait for you.
            </>
          }
        >
          <Button size="sm" disabled={!(canDictate && canRead) || activeThread === undefined} title={!(canDictate && canRead) ? "Needs dictation on and a voice to read answers" : activeThread === undefined ? "Open a thread first" : undefined} onClick={() => activeThread !== undefined && (set({ settings: false }), startTalking(activeThread))}>
            Try it in this thread
          </Button>
        </Row>
      </Section>
    </div>
  )
}
