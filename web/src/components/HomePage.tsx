import React, { useState } from 'react';
import { ArrowRight, Chrome, Download, Headphones, Mic, ShieldCheck, Terminal } from 'lucide-react';
import { Hint, JARGON, type JargonKey } from './ui';

interface Props {
  online: boolean;
  hosted: boolean;
  asrBackend: string;
  ttsBackend: string;
  onTryLive: () => void;
  onMeetingTest: () => void;
  onOpenDashboard: () => void;
}

type Route = 'chrome' | 'teams';

const GLOSSARY_ORDER: JargonKey[] = ['localOnly', 'register', 'echoGate', 'backchannels', 'denglisch', 'glossary'];

export function HomePage({ online, hosted, asrBackend, ttsBackend, onTryLive, onMeetingTest, onOpenDashboard }: Props) {
  const [route, setRoute] = useState<Route>('chrome');
  const serverOk = online && !hosted;

  return (
    <div className="home">
      <section className="hero" aria-labelledby="home-h">
        <div className="hero-copy">
          <p className="eyebrow">DE ↔ EN interpreter for video calls</p>
          <h2 id="home-h" className="hero-h2">
            Understand German calls in English, and answer in German, <span>live, on your own computer.</span>
          </h2>
          <p className="hero-lead">
            Live Interpreter listens to a Microsoft Teams or Google Meet call, shows English subtitles for what
            your German colleagues say, and speaks your English replies in German.
          </p>
          <div className="pill-row">
            <button type="button" className="btn btn-accent btn-lg btn-cta" onClick={onTryLive}>
              <Mic size={19} aria-hidden="true" /> Try it live
              <ArrowRight size={17} aria-hidden="true" />
            </button>
            <button type="button" className="btn btn-lg" onClick={onMeetingTest}>
              Test it in a real meeting
            </button>
          </div>
          <p className="muted">
            <ShieldCheck size={14} aria-hidden="true" /> <Hint term="localOnly">Private by default</Hint>
            {' '}Your audio stays on this computer. The test takes about a minute.
          </p>
        </div>

        <div className="card hero-card" aria-label="Example">
          <p className="subtitle-tag">German (heard)</p>
          <p className="demo-src" lang="de">Können wir das Ticket heute noch im Sprint deployen?</p>
          <div className="arrow-line" aria-hidden="true"><span /></div>
          <p className="subtitle-tag">English (subtitle)</p>
          <p className="demo-dst" lang="en">Can we still deploy this ticket in today’s sprint?</p>
        </div>
      </section>

      <section className="status-strip" aria-label="System status">
        <div className={`status-cell ${serverOk ? 'ok' : 'off'}`}>
          <span className="status-dot" aria-hidden="true" />
          <div>
            <div className="status-label">Local server</div>
            <div className="status-value">
              {serverOk ? 'Connected' : hosted ? 'Not on this web page' : 'Not running'}
            </div>
          </div>
        </div>
        <div className={`status-cell ${serverOk && asrBackend !== 'local-vad-fallback' && !asrBackend.includes('loading') ? 'ok' : serverOk ? 'warn' : 'off'}`}>
          <span className="status-dot" aria-hidden="true" />
          <div>
            <div className="status-label">Speech recognition</div>
            <div className="status-value">{serverOk ? (asrBackend === 'local-vad-fallback' ? 'No model installed' : asrBackend.includes('loading') ? 'Loading model…' : asrBackend) : 'Needs server'}</div>
          </div>
        </div>
        <div className={`status-cell ${serverOk ? 'ok' : 'off'}`}>
          <span className="status-dot" aria-hidden="true" />
          <div>
            <div className="status-label">Spoken voice</div>
            <div className="status-value">{serverOk ? ttsBackend : 'Needs server'}</div>
          </div>
        </div>
      </section>

      <section id="setup" className="card" aria-labelledby="setup-h">
        <div className="card-hdr">
          <h3 className="card-title" id="setup-h">How to set it up in 3 steps</h3>
          <div className="seg" role="tablist" aria-label="Where do you take your calls?">
            <button type="button" role="tab" aria-selected={route === 'chrome'} className={`seg-btn ${route === 'chrome' ? 'active' : ''}`} onClick={() => setRoute('chrome')}>
              <Chrome size={14} aria-hidden="true" /> Chrome (Meet, Teams in browser)
            </button>
            <button type="button" role="tab" aria-selected={route === 'teams'} className={`seg-btn ${route === 'teams' ? 'active' : ''}`} onClick={() => setRoute('teams')}>
              <Headphones size={14} aria-hidden="true" /> Teams desktop app
            </button>
          </div>
        </div>

        {route === 'chrome' ? (
          <ol className="steps">
            <li>
              <span className="step-no">1</span>
              <div>
                <h4>Start the local server</h4>
                <p>In a terminal in the project folder:</p>
                <code className="cmd"><Terminal size={13} aria-hidden="true" /> uv run --extra local-ml python -m live_interpreter</code>
              </div>
            </li>
            <li>
              <span className="step-no">2</span>
              <div>
                <h4>Add the Chrome extension</h4>
                <p>
                  {serverOk ? (
                    <a href="/api/extension/download" className="btn btn-sm">
                      <Download size={13} aria-hidden="true" /> Download extension (zip)
                    </a>
                  ) : (
                    'Start the server to download the zip, or use the chrome-extension folder directly.'
                  )}
                </p>
                <p>Unzip it, open <code>chrome://extensions</code>, switch on Developer mode, press “Load unpacked” and pick the folder.</p>
              </div>
            </li>
            <li>
              <span className="step-no">3</span>
              <div>
                <h4>Join your call and press “Capture Meeting Tab”</h4>
                <p>Open the extension’s side panel. German speech becomes English subtitles. Hold the big button to answer in English and the other side hears German.</p>
              </div>
            </li>
          </ol>
        ) : (
          <ol className="steps">
            <li>
              <span className="step-no">1</span>
              <div>
                <h4>Install a virtual audio cable</h4>
                <p>Install VB-Cable (Windows) or BlackHole (Mac). It lets the interpreter feed its voice into Teams as if it were a microphone.</p>
              </div>
            </li>
            <li>
              <span className="step-no">2</span>
              <div>
                <h4>Start the server with audio support</h4>
                <code className="cmd"><Terminal size={13} aria-hidden="true" /> uv run --extra local-ml --extra desktop-audio python -m live_interpreter</code>
                <p>In Teams, set the microphone to the cable and keep headphones on so the call audio is not picked up twice.</p>
              </div>
            </li>
            <li>
              <span className="step-no">3</span>
              <div>
                <h4>Start the desktop bridge</h4>
                <p>
                  Open the{' '}
                  <button type="button" className="link-btn" onClick={onOpenDashboard}>Dashboard</button>
                  , go to “Audio &amp; Chrome Bridge” and press Start.
                </p>
              </div>
            </li>
          </ol>
        )}
        <p className="muted">Not sure it works? Use <button type="button" className="link-btn" onClick={onTryLive}>Try it live</button> first. It needs only the server and a browser.</p>
      </section>

      <section className="card" aria-labelledby="words-h">
        <h3 className="card-title" id="words-h">What the words in this app mean</h3>
        <dl className="jargon-grid">
          {GLOSSARY_ORDER.map((k) => (
            <div key={k} className="jargon-item">
              <dt>{JARGON[k].label} <span className="tech">({JARGON[k].tech})</span></dt>
              <dd>{JARGON[k].text}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
