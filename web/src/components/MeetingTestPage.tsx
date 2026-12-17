import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Chrome,
  Copy,
  Download,
  ExternalLink,
  Headphones,
  Play,
  Square,
} from 'lucide-react';
import { fetchDevices, startDesktopBridge, synthesizeSpeech, type AudioDiagnostics, type DesktopBridgeStatus } from '../api';

interface Props {
  online: boolean;
  hosted: boolean;
  asrBackend: string;
  mtBackend: string;
  devices: AudioDiagnostics;
  bridgeStatus: DesktopBridgeStatus | null;
  onDevices: (d: AudioDiagnostics) => void;
  onBridge: (s: DesktopBridgeStatus) => void;
  onTryLive: () => void;
}

type Route = 'chrome' | 'teams';
type Tone = 'ok' | 'todo' | 'warn';

const REHEARSAL = [
  'Können wir das Ticket heute noch im Sprint deployen?',
  'Guten Morgen zusammen, können Sie mich gut hören?',
  'Wir brauchen noch die Freigabe vom Fachbereich, bevor wir das Release starten.',
];

const SERVER_CMD = 'uv run --extra local-ml --extra local-mt python -m live_interpreter';
const DESKTOP_CMD = 'uv run --extra local-ml --extra local-mt --extra desktop-audio python -m live_interpreter';

function useChecked(key: string): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(() => {
    try {
      return localStorage.getItem(`li-check-${key}`) === '1';
    } catch {
      return false;
    }
  });
  return [
    v,
    (next: boolean) => {
      setV(next);
      try {
        localStorage.setItem(`li-check-${key}`, next ? '1' : '0');
      } catch {
        // ignore
      }
    },
  ];
}

function Step(props: { n: number; tone: Tone; title: string; children: React.ReactNode }) {
  return (
    <li className={`check-step ${props.tone}`}>
      <span className="check-badge" aria-hidden="true">
        {props.tone === 'ok' ? <Check size={15} /> : props.tone === 'warn' ? <AlertTriangle size={15} /> : props.n}
      </span>
      <div className="check-body">
        <h4>
          {props.title}
          <span className="sr-only">
            {props.tone === 'ok' ? ' (done)' : props.tone === 'warn' ? ' (needs attention)' : ' (to do)'}
          </span>
        </h4>
        {props.children}
      </div>
    </li>
  );
}

function CopyLine({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <span className="copy-line">
      <code className="cmd">{text}</code>
      <button
        type="button"
        className="btn btn-sm"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setDone(true);
            window.setTimeout(() => setDone(false), 1500);
          });
        }}
      >
        <Copy size={13} aria-hidden="true" /> {done ? 'Copied' : 'Copy'}
      </button>
    </span>
  );
}

export function MeetingTestPage(props: Props) {
  const { online, hosted, asrBackend, mtBackend, devices, bridgeStatus } = props;
  const [route, setRoute] = useState<Route>('chrome');
  const serverOk = online && !hosted;
  const asrOk = serverOk && asrBackend !== 'local-vad-fallback' && !asrBackend.includes('loading');
  const mtOk = serverOk && mtBackend.startsWith('opus-mt');
  const host = typeof window !== 'undefined' ? window.location.host : '127.0.0.1:8765';
  const nonDefaultHost = serverOk && host !== '127.0.0.1:8765';

  const [extDone, setExtDone] = useChecked('extension');
  const [meetDone, setMeetDone] = useChecked('meeting');
  const [capDone, setCapDone] = useChecked('capture');
  const [sentence, setSentence] = useState(REHEARSAL[0]);
  const [playing, setPlaying] = useState(false);
  const [rehearsalMsg, setRehearsalMsg] = useState('');
  const [audioEl, setAudioEl] = useState<HTMLAudioElement | null>(null);
  const [bridgeMsg, setBridgeMsg] = useState('');

  useEffect(() => {
    if (!serverOk) return;
    void fetchDevices().then(props.onDevices).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverOk]);

  const rehearse = async () => {
    setRehearsalMsg('');
    setPlaying(true);
    try {
      const out = await synthesizeSpeech(sentence, 'de');
      if (out.tts_provider === 'wav-cue') {
        setRehearsalMsg('No German voice is installed on this PC, so only a tone plays. Use a second device instead.');
      }
      const audio = new Audio(`data:audio/wav;base64,${out.audio_b64}`);
      setAudioEl(audio);
      audio.onended = () => setPlaying(false);
      await audio.play();
    } catch {
      setRehearsalMsg('Could not play the sample. Is the local server running?');
      setPlaying(false);
    }
  };

  const stop = () => {
    audioEl?.pause();
    setPlaying(false);
  };

  const cable = devices.virtual_cable_detected;
  const desktopAudio = devices.sounddevice_installed;

  return (
    <div className="meeting-page">
      <section className="page-head">
        <h2>Test it in a real meeting</h2>
        <p>
          Follow the steps in order. The green ticks are checked for you; the others you tick yourself. You can do the
          whole test alone.
        </p>
        <div className="seg" role="tablist" aria-label="Where do you take your meetings?">
          <button type="button" role="tab" aria-selected={route === 'chrome'} className={`seg-btn ${route === 'chrome' ? 'active' : ''}`} onClick={() => setRoute('chrome')}>
            <Chrome size={14} aria-hidden="true" /> Chrome: Meet or Teams in the browser (works now)
          </button>
          <button type="button" role="tab" aria-selected={route === 'teams'} className={`seg-btn ${route === 'teams' ? 'active' : ''}`} onClick={() => setRoute('teams')}>
            <Headphones size={14} aria-hidden="true" /> Teams desktop app
          </button>
        </div>
      </section>

      {route === 'chrome' ? (
        <ol className="check-list">
          <Step n={1} tone={serverOk ? 'ok' : 'warn'} title={serverOk ? `Server is running (${host})` : 'Start the local server'}>
            {!serverOk && (
              <>
                <p>In a terminal in the project folder:</p>
                <CopyLine text={SERVER_CMD} />
                <p>The first start downloads the local models once (a few hundred MB). Then reload this page.</p>
              </>
            )}
            {serverOk && (
              <p className="muted">
                Speech recognition: <strong>{asrOk ? asrBackend : 'no model installed'}</strong> · Translation:{' '}
                <strong>{mtOk ? 'local neural model' : 'basic rules only'}</strong>
                {!asrOk || !mtOk ? ' (start with the command above to get both)' : ''}
              </p>
            )}
          </Step>

          <Step n={2} tone={extDone ? 'ok' : 'todo'} title="Add the Chrome extension (once)">
            <p>
              <a className="btn btn-sm" href="/api/extension/download">
                <Download size={13} aria-hidden="true" /> Download extension (zip)
              </a>
            </p>
            <ol className="mini-steps">
              <li>Unzip it to a folder you keep, for example <code>Documents\live-interpreter-extension</code>.</li>
              <li>In Chrome open <CopyLine text="chrome://extensions" /> (type it in the address bar; web pages cannot open it).</li>
              <li>Switch on <strong>Developer mode</strong> (top right), press <strong>Load unpacked</strong> and choose the unzipped folder.</li>
              <li>Click the puzzle icon and pin <strong>Live Interpreter</strong>.</li>
            </ol>
            <label className="check">
              <input type="checkbox" checked={extDone} onChange={(e) => setExtDone(e.target.checked)} /> The extension is loaded
            </label>
          </Step>

          {nonDefaultHost && (
            <Step n={3} tone="warn" title={`Tell the extension this server's address (${host})`}>
              <p>
                The extension looks for <code>127.0.0.1:8765</code> by default, but this server is on <code>{host}</code>.
                Open the side panel, expand <strong>Server address</strong>, enter <code>{host}</code> and press Save.
              </p>
            </Step>
          )}

          <Step n={nonDefaultHost ? 4 : 3} tone={meetDone ? 'ok' : 'todo'} title="Open a test meeting (alone is fine)">
            <p className="pill-row">
              <a className="btn btn-sm" href="https://meet.google.com/new" target="_blank" rel="noopener noreferrer">
                <ExternalLink size={13} aria-hidden="true" /> Start a Google Meet
              </a>
              <a className="btn btn-sm" href="https://teams.microsoft.com/" target="_blank" rel="noopener noreferrer">
                <ExternalLink size={13} aria-hidden="true" /> Teams on the web (Meet now)
              </a>
            </p>
            <p className="muted">Allow the microphone in the meeting if Chrome asks.</p>
            <label className="check">
              <input type="checkbox" checked={meetDone} onChange={(e) => setMeetDone(e.target.checked)} /> I am in a meeting tab
            </label>
          </Step>

          <Step n={nonDefaultHost ? 5 : 4} tone={capDone ? 'ok' : 'todo'} title="Open the side panel and start capturing">
            <p>
              On the meeting tab click the <strong>Live Interpreter</strong> icon, then press{' '}
              <strong>Capture Meeting Tab</strong>. The dot at the top turns green and the <em>Call audio level</em> bar moves
              when someone talks.
            </p>
            <label className="check">
              <input type="checkbox" checked={capDone} onChange={(e) => setCapDone(e.target.checked)} /> Capturing, dot is green
            </label>
          </Step>

          <Step n={nonDefaultHost ? 6 : 5} tone="todo" title="Hear German, read English (rehearsal)">
            <p>
              <strong>Option A, only this PC:</strong> stay on <em>this</em> tab, open the side panel, press{' '}
              <strong>Capture Meeting Tab</strong> here, then play a German sentence below. The tab capture hears it like a
              colleague speaking, and English subtitles appear in the side panel.
            </p>
            <div className="field">
              <label className="field-label" htmlFor="rehearsal-sentence">German sentence</label>
              <select id="rehearsal-sentence" value={sentence} onChange={(e) => setSentence(e.target.value)}>
                {REHEARSAL.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </div>
            <div className="pill-row">
              <button type="button" className="btn btn-teal" onClick={() => void rehearse()} disabled={!serverOk || playing}>
                <Play size={15} aria-hidden="true" /> {playing ? 'Playing…' : 'Play German sentence'}
              </button>
              {playing && (
                <button type="button" className="btn" onClick={stop}>
                  <Square size={14} aria-hidden="true" /> Stop
                </button>
              )}
            </div>
            {rehearsalMsg && <p className="inline-error" role="alert">{rehearsalMsg}</p>}
            <p>
              <strong>Option B, in the real meeting:</strong> join the same meeting from your phone, mute the phone speaker,
              and say a German sentence into the phone. The PC tab receives it as a remote voice, exactly like a client.
            </p>
            <p className="muted">
              Why not the meeting tab for option A? Tab capture only hears the tab it is started on, and a meeting that you
              are alone in plays no audio.
            </p>
          </Step>

          <Step n={nonDefaultHost ? 7 : 6} tone="todo" title="Answer in English">
            <p>
              Turn on <strong>WebRTC Mic: On</strong> in the side panel, then hold <strong>Hold and speak English</strong>. Other
              people in the meeting should hear your sentence in German (use your phone from option B above to check).
            </p>
          </Step>
        </ol>
      ) : (
        <ol className="check-list">
          <Step n={1} tone={serverOk && desktopAudio ? 'ok' : 'warn'} title="Start the server with audio support">
            <p>{serverOk ? (desktopAudio ? 'Audio support is installed.' : 'The server runs, but audio support is missing (sounddevice not installed).') : 'The server is not running.'}</p>
            {!(serverOk && desktopAudio) && (
              <>
                <p>Stop the server and start it with the audio extra:</p>
                <CopyLine text={DESKTOP_CMD} />
              </>
            )}
          </Step>

          <Step n={2} tone={cable ? 'ok' : 'warn'} title={cable ? `Virtual cable found: ${devices.virtual_cable_name ?? 'VB-Cable'}` : 'Install VB-Cable (virtual audio cable)'}>
            {!cable && (
              <>
                <p>
                  <a className="btn btn-sm" href="https://vb-audio.com/Cable/" target="_blank" rel="noopener noreferrer">
                    <ExternalLink size={13} aria-hidden="true" /> vb-audio.com/Cable
                  </a>
                </p>
                <p>Download, unzip, run <code>VBCABLE_Setup_x64.exe</code> as administrator, then <strong>restart the PC</strong>. Reload this page afterwards.</p>
              </>
            )}
            {cable && <p className="muted">The interpreter will send its German voice into the cable.</p>}
          </Step>

          <Step n={3} tone="todo" title="Choose the devices in Teams">
            <p>In Teams open <strong>Settings, Devices</strong> and set:</p>
            <ul className="mini-steps">
              <li>Microphone: <strong>{devices.recommended_teams_mic ?? 'CABLE Output (VB-Audio Virtual Cable)'}</strong></li>
              <li>Speaker: your <strong>headphones</strong> ({devices.recommended_headphones ?? 'wear them so the call is not picked up twice'})</li>
            </ul>
            {devices.setup_steps.length > 0 && (
              <details>
                <summary>More steps from the server</summary>
                <ul className="mini-steps">
                  {devices.setup_steps.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </details>
            )}
          </Step>

          <Step n={4} tone={bridgeStatus?.running ? 'ok' : 'todo'} title="Start the desktop bridge">
            <p>
              <button
                type="button"
                className="btn btn-accent btn-sm"
                disabled={!serverOk || !cable || !desktopAudio || bridgeStatus?.running}
                onClick={() => {
                  setBridgeMsg('');
                  startDesktopBridge()
                    .then((s) => {
                      props.onBridge(s);
                      if (s.last_error) setBridgeMsg(s.last_error);
                    })
                    .catch(() => setBridgeMsg('The bridge could not be started.'));
                }}
              >
                {bridgeStatus?.running ? 'Bridge is running' : 'Start bridge'}
              </button>
            </p>
            {bridgeStatus?.last_error && <p className="inline-error" role="alert">{bridgeStatus.last_error}</p>}
            {bridgeMsg && <p className="inline-error" role="alert">{bridgeMsg}</p>}
            {(!cable || !desktopAudio) && <p className="muted">Finish steps 1 and 2 first.</p>}
          </Step>

          <Step n={5} tone="todo" title="Join a Teams meeting and talk">
            <p>
              Start <strong>Meet now</strong> in Teams (alone is fine, or invite your phone). German speech from the other
              side appears as English text in the <button type="button" className="link-btn" onClick={props.onTryLive}>Dashboard
              live feed</button>; your English replies are spoken in German into the meeting.
            </p>
          </Step>
        </ol>
      )}

      <section className="card" aria-labelledby="see-h">
        <h3 className="card-title" id="see-h">What you should see</h3>
        <ul className="mini-steps">
          <li>A green dot and "Connected" in the side panel, and the call audio bar moving while someone speaks.</li>
          <li>The German sentence and its English translation appear within a few seconds of the speaker finishing.</li>
          <li>Terms from your word list (Abnahme, Fachbereich, Ticket, Sprint) come out the way you defined them.</li>
          <li>After your English reply, the other side hears German and the interpreter ignores its own voice for a moment.</li>
        </ul>
      </section>

      <section className="card" aria-labelledby="trouble-h">
        <h3 className="card-title" id="trouble-h">If something does not work</h3>
        <div className="trouble">
          <details>
            <summary>No subtitles appear</summary>
            <p>Press <strong>Capture Meeting Tab</strong> while the meeting tab is the active tab in that window. Check that the dot is green and the tab is not muted. If the dot is red, the extension cannot find the server: see "Server address" below.</p>
          </details>
          <details>
            <summary>The extension says the server was not found</summary>
            <p>Open the side panel, expand <strong>Server address</strong>, enter <code>{host}</code> and Save. Make sure the server window is still open.</p>
          </details>
          <details>
            <summary>The interpreter translates itself, or I hear echo</summary>
            <p>Wear headphones. The echo protection ignores the microphone for about half a second after the interpreter speaks, but speakers can still feed the voice back into the microphone.</p>
          </details>
          <details>
            <summary>A word is translated wrongly</summary>
            <p>Open <button type="button" className="link-btn" onClick={props.onTryLive}>Try it live</button>, type the sentence, rate it "Needs work" and write the right translation. Use "Add to word list" for company terms.</p>
          </details>
          <details>
            <summary>It is too slow</summary>
            <p>Speech recognition is the slow step on a busy PC. Set <code>WHISPER_MODEL_SIZE=tiny</code> in the <code>.env</code> file and restart. Close heavy programs.</p>
          </details>
          <details>
            <summary>Microphone blocked (other side cannot hear German)</summary>
            <p>Press <strong>Mic Setup</strong> in the side panel once and allow the microphone for the extension. In the meeting, make sure the meeting microphone is Chrome's default.</p>
          </details>
          <details>
            <summary>Teams desktop: no voice reaches the meeting</summary>
            <p>Check that Teams uses <strong>CABLE Output</strong> as its microphone and that the bridge shows "running". Restart Teams after installing VB-Cable.</p>
          </details>
        </div>
      </section>
    </div>
  );
}
