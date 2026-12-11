import { useEffect, useState } from "react";
import * as engineApi from "../lib/engine";
import { describeTrigger, isPress } from "../lib/midiLearn";
import * as timing from "../lib/timing";
import type { MidiTrigger, TimingStatus } from "../lib/showfile/generated";
import { MidiBindingMenu } from "./MidiBindingMenu";
import { Button } from "./ui/button";
import { cn, unlessEqual } from "../lib/utils";

const POLL_MS = 250;
const TIMING_POLL_MS = 500;
/** The beat light stays lit for this fraction of each beat. */
const BEAT_FLASH = 0.15;

/** TAP, with a right-click menu to bind it to a MIDI pad or button (saved
 * per machine with the timing settings). */
function TapButton({ status, onStatus, onBpm }: { status: TimingStatus | null; onStatus: (s: TimingStatus) => void; onBpm: (bpm: number) => void }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const binding = status?.settings.tapMidi ?? null;

  const bind = (tapMidi: MidiTrigger | null) => {
    if (!status) return;
    void timing
      .timingConfigure({ ...status.settings, tapMidi })
      .then(onStatus)
      .catch(() => undefined);
  };

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="relative font-semibold"
        title={`Tap the tempo${binding ? ` (also ${describeTrigger(binding)})` : ""}. Right-click to bind a MIDI pad.`}
        // pointerdown, not click: a tap should land when the finger lands.
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          void engineApi.tapTempo().then(onBpm).catch(() => undefined);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        TAP
        {binding && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary" />}
      </Button>
      {menu && (
        <MidiBindingMenu
          x={menu.x}
          y={menu.y}
          title="Tap from MIDI"
          binding={binding}
          accept={isPress}
          hint="Press a pad or button…"
          noPorts={status?.settings.controllerPorts.length === 0}
          onBind={bind}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}

/** The global tempo (BUILD_PLAN Phase 7): BPM field, TAP, and a light on
 * every beat. BPM-synced effects and pixel maps follow it. */
export function TempoControl() {
  const [bpm, setBpm] = useState(120);
  const [onBeat, setOnBeat] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [timingStatus, setTimingStatus] = useState<TimingStatus | null>(null);

  useEffect(() => {
    const poll = () =>
      void timing
        .timingStatus()
        .then((s) => setTimingStatus(unlessEqual<TimingStatus | null>(s)))
        .catch(() => undefined);
    poll();
    const id = setInterval(poll, TIMING_POLL_MS);
    return () => clearInterval(id);
  }, []);

  // The beat light runs off a local clock between polls: the last polled
  // beat position, advanced at the beat rate measured across polls (which
  // folds in the rate master), so it flashes on time without polling at
  // animation rate.
  useEffect(() => {
    let sync: { beat: number; at: number; perMs: number } | null = null;
    let raf = 0;
    const poll = () =>
      void engineApi
        .tempoStatus()
        .then((status) => {
          const at = performance.now();
          const nominal = status.bpm / 60_000;
          let perMs = nominal;
          if (sync) {
            const measured = (status.beat - sync.beat) / (at - sync.at);
            // Ignore jumps (beat re-align, BPM change) and stalls.
            if (measured > 0 && measured < nominal * 3) perMs = measured;
          }
          sync = { beat: status.beat, at, perMs };
          setBpm(status.bpm);
        })
        .catch(() => undefined);
    const frame = () => {
      if (sync) {
        const beat = sync.beat + (performance.now() - sync.at) * sync.perMs;
        setOnBeat(beat % 1 < BEAT_FLASH);
      }
      raf = requestAnimationFrame(frame);
    };
    poll();
    const id = setInterval(poll, POLL_MS);
    raf = requestAnimationFrame(frame);
    return () => {
      clearInterval(id);
      cancelAnimationFrame(raf);
    };
  }, []);

  const commit = () => {
    if (draft === null) return;
    const value = Number(draft);
    if (draft.trim() !== "" && Number.isFinite(value)) void engineApi.setBpm(value);
    setDraft(null);
  };

  return (
    <div className="flex items-center gap-1.5" title="Show tempo: BPM-synced effects and pixel maps follow it">
      <span
        className={cn("h-2.5 w-2.5 rounded-full transition-colors", onBeat ? "bg-primary" : "bg-muted-foreground/30")}
      />
      <input
        type="text"
        inputMode="decimal"
        aria-label="BPM"
        value={draft ?? bpm.toFixed(1)}
        onFocus={(e) => {
          setDraft(bpm.toFixed(1));
          e.currentTarget.select();
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          else if (e.key === "Escape") {
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
        className="h-8 w-14 rounded border border-input bg-transparent px-1 text-right text-sm tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      <span className="text-xs text-muted-foreground">BPM</span>
      <TapButton status={timingStatus} onStatus={setTimingStatus} onBpm={setBpm} />
      {timingStatus && (
        <select
          aria-label="Tempo source"
          title={
            timingStatus.settings.tempoSource === "audio"
              ? timingStatus.audio.error ?? (timingStatus.audio.locked ? "Locked to the audio input" : "Listening for a beat…")
              : "Where the tempo comes from (more in the Timing tab)"
          }
          value={timingStatus.settings.tempoSource}
          onChange={(e) =>
            void timing
              .timingConfigure({ ...timingStatus.settings, tempoSource: e.target.value as TimingStatus["settings"]["tempoSource"] })
              .then(setTimingStatus)
              .catch(() => undefined)
          }
          className={cn(
            "h-8 rounded border border-input bg-transparent px-1 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            timingStatus.settings.tempoSource === "audio" && timingStatus.audio.locked && "border-success text-success",
          )}
        >
          {timing.TEMPO_SOURCES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
