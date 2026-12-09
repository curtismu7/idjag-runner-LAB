import React, { useCallback, useEffect, useState } from 'react';
import { api, WORKSPACE } from './api.js';
import FlowTab from './FlowTab.jsx';
import TraceTab from './TraceTab.jsx';
import InspectorTab from './InspectorTab.jsx';
import AboutTab from './AboutTab.jsx';
import TalkTrackTab from './TalkTrackTab.jsx';
import SeGuideTab from './SeGuideTab.jsx';
import DiagramView from './DiagramView.jsx';
import { DiagramTab } from './DiagramTab.jsx';
import ShellBar from './top-menu/ShellBar.jsx';
import VerifyMark from './components/VerifyMark.jsx';
import { applyFontSize } from './top-menu/TopMenu.jsx';
import HelpDialog from './help-dialog/HelpDialog.jsx';
import ModeModal from './mode-modal/ModeModal.jsx';
import { HELP_SECTIONS } from './helpContent';
import talkTrack from '../../docs/talk-track.md?raw';

// The Real-or-mock modal (shared mode-modal) replaces the per-tab banner. This lab has no mock and no Mode switch (it always drives a real PingFederate),
// so the mode is fixed at real and only its line is written here.
const MODE_LINES = {
  real: 'Every call and token is real: the lab drives a real PingFederate, starting on the preset demo PingFederate unless you change the runtime. The diagrams (Diagram and Flow tabs) are illustrations only.',
};

const TABS = [
  { id: 'flow', label: 'Flow' },
  { id: 'trace', label: 'Trace' },
  { id: 'jwks', label: 'JWKS / Inspector' },
  { id: 'guide', label: 'Setup guide' },
  { id: 'diagram', label: 'Diagram' },
  { id: 'about', label: 'About' },
  { id: 'talk', label: 'Talk track' },
];

// Per-tab sections of docs/talk-track.md shown in the presenter-say aside (heading prefixes to match on).
const SAY = {
  flow: ['Say this first', 'Act 1', 'Act 2', 'Act 3', 'Act 4', 'Close'],
  trace: ['Act 1', 'Act 2', 'Act 3', 'Act 4'],
  jwks: ['Setup', 'The Inspector', 'Act 3'],
  diagram: ['What to say about PingFederate'],
  about: ['What this lab is', 'What to say about PingFederate', 'Close'],
  talk: [],
};

function sayFor(lines, tabId) {
  const wanted = SAY[tabId] || [];
  const out = [];
  let current = null;
  for (const raw of lines) {
    const h = /^##\s+(.*)$/.exec(raw);
    if (h) current = h[1];
    if (current && wanted.some((w) => current.startsWith(w)) && raw.trim() && !/^#/.test(raw)) out.push(raw);
  }
  return out;
}

const sayLines = talkTrack.split('\n');

function themeOf() {
  try { return localStorage.getItem('idjag_theme') || 'auto'; } catch { return 'auto'; }
}

function fontOf() {
  try { return localStorage.getItem('ilr.font') || 'M'; } catch { return 'M'; }
}

export default function App() {
  const [tab, setTab] = useState('flow');
  const [runtimeUrl, setRuntimeUrl] = useState('');
  const [info, setInfo] = useState(null);
  const [theme, setTheme] = useState(themeOf());
  const [fontStep, setFontStep] = useState(fontOf());
  const [presenter, setPresenter] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [resetCount, setResetCount] = useState(0);
  const [consoleExtra, setConsoleExtra] = useState(null);
  const shellExtras = React.useMemo(() => (
    <VerifyMark id="idjag-runner" headers={{ 'X-Lab-Workspace': WORKSPACE }} />
  ), []);
  const onConsoleViewChange = useCallback((view, extra) => {
    setConsoleExtra({ node: <>{shellExtras}{extra?.node}</>, sheet: <>{shellExtras}{extra?.sheet}</> });
  }, [shellExtras]);

  const reset = async () => {
    try { await api('/api/reset', { method: 'POST', body: {} }); } catch { /* reset the view anyway */ }
    setResetCount((n) => n + 1);
  };

  useEffect(() => {
    const on = (e) => {
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (e.key === 'p' || e.key === 'P') setPresenter((v) => !v);
      else if (e.key === 'Escape') setPresenter(false);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  useEffect(() => {
    api('/api/info').then((data) => { setInfo(data); setRuntimeUrl(data.runtimeUrl); }).catch(() => setRuntimeUrl('(unreachable)'));
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (theme && theme !== 'auto') root.setAttribute('data-theme', theme);
    else root.removeAttribute('data-theme');
    try {
      if (theme && theme !== 'auto') localStorage.setItem('idjag_theme', theme);
      else localStorage.removeItem('idjag_theme');
    } catch { /* ignore */ }
  }, [theme]);

  useEffect(() => {
    applyFontSize(fontStep);
    try { localStorage.setItem('ilr.font', fontStep); } catch { /* ignore */ }
  }, [fontStep]);

  // Secrets live only in component state; a page unload clears them with the tab's memory.
  useEffect(() => {
    const clear = () => {
      for (const id of ['f-pass', 'f-csec']) {
        const el = document.getElementById(id);
        if (el) el.value = '';
      }
    };
    window.addEventListener('unload', clear);
    return () => window.removeEventListener('unload', clear);
  }, []);

  return (
    <div className={`app${presenter ? ' app--presenter' : ''}`}>
      <ShellBar
        brand={{ name: 'ID-JAG Runner', logo: { src: './branding/ping-identity.svg', alt: 'Ping Identity', width: 138, height: 24 } }}
        nav={{ items: TABS, current: tab, onSelect: setTab }}
        theme={{ value: theme, onChange: setTheme }}
        fontSize={{ value: fontStep, onChange: setFontStep }}
        help={{ onClick: () => setHelpOpen(true), title: 'What this lab is, and what is simulated' }}
        version={info?.demo?.version ? `v${info.demo.version}` : null}
        onReset={reset}
        shelf={{ headers: { 'X-Lab-Workspace': WORKSPACE } }}
        extra={tab === 'flow' ? consoleExtra : null}
        present={{ active: presenter, onToggle: () => setPresenter((v) => !v) }}
        talkTrack={{ active: tab === 'talk', onToggle: () => setTab('talk') }}
      >
        <VerifyMark id="idjag-runner" headers={{ 'X-Lab-Workspace': WORKSPACE }} />
      </ShellBar>
      <div hidden={tab !== 'flow'} aria-hidden={tab !== 'flow' || undefined} inert={tab !== 'flow'}>
        <FlowTab key={`flow-${resetCount}`} shellBar={{ brand: { name: 'ID-JAG Runner' } }} externalHeader onViewChange={onConsoleViewChange} onReset={reset} />
      </div>
      <div hidden={tab === 'flow'}>
        <main className="page">
          {presenter && tab !== 'talk' ? (
            <aside className="presenter-say" aria-label="Talk track">
              {sayFor(sayLines, tab).map((l, i) => (
                <p key={i} className={/^\d+\./.test(l) ? 'talk__step' : ''}>{l}</p>
              ))}
            </aside>
          ) : null}
          {tab === 'trace' ? <TraceTab key={`trace-${resetCount}`} /> : null}
          {tab === 'jwks' ? <InspectorTab runtimeUrl={runtimeUrl} onRuntimeChanged={setRuntimeUrl} /> : null}
          {tab === 'guide' ? <SeGuideTab /> : null}
          {tab === 'diagram' ? <DiagramTab /> : null}
          {tab === 'about' ? <AboutTab /> : null}
          {tab === 'talk' ? <TalkTrackTab /> : null}
        </main>
      </div>
      <ModeModal mode="real" lines={MODE_LINES} storageKey="ilr-mode" />
      <HelpDialog isOpen={helpOpen} onClose={() => setHelpOpen(false)} sections={HELP_SECTIONS} docsUrl='https://github.com/curtismu7/idjag-runner-LAB#readme' />
    </div>
  );
}
