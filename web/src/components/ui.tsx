import React, { useEffect, useId, useState } from 'react';
import { HelpCircle, Moon, Sun } from 'lucide-react';

/** Plain-language explanations for the terms used across the UI. Single source of truth. */
export const JARGON = {
  echoGate: {
    label: 'Echo protection',
    tech: 'half-duplex echo gate',
    text: 'While the interpreter is speaking, it ignores the microphone for a moment so it never translates its own voice.',
  },
  register: {
    label: 'Formal or casual German',
    tech: 'register Sie / Du',
    text: 'German has a formal "Sie" (use it with clients) and a casual "du" (use it with your team). Translations into German follow your choice.',
  },
  backchannels: {
    label: 'Quick replies',
    tech: 'backchannels',
    text: 'Short stock answers such as "Got it" or "One moment please" that play in German at once, without waiting for a translation.',
  },
  localOnly: {
    label: 'Private (stays on this computer)',
    tech: 'local-only / DSGVO mode',
    text: 'Speech and text are processed on this computer only. Nothing is sent to a cloud service. This is the default.',
  },
  denglisch: {
    label: 'Mixed German-English',
    tech: 'Denglisch',
    text: 'Office German is full of English words ("Ticket", "Sprint", "deployen"). The interpreter keeps those words instead of mistranslating them.',
  },
  glossary: {
    label: 'Your word list',
    tech: 'glossary',
    text: 'Company terms with the translation you want, for example "Abnahme" = "client sign-off". It is applied before the translation is shown.',
  },
} as const;

export type JargonKey = keyof typeof JARGON;

/** A small "?" button that shows a plain-language explanation on hover, focus or tap. */
export function Hint({ term, children }: { term: JargonKey; children?: React.ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const j = JARGON[term];
  return (
    <span className="hint-wrap">
      {children}
      <button
        type="button"
        className="hint-btn"
        aria-label={`What does "${j.tech}" mean?`}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onBlur={() => setOpen(false)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
      >
        <HelpCircle size={14} aria-hidden="true" />
      </button>
      {open && (
        <span role="tooltip" id={id} className="hint-pop">
          <strong>{j.tech}</strong>
          {j.text}
        </span>
      )}
    </span>
  );
}

export type ThemeChoice = 'light' | 'dark';

export function useTheme(): [ThemeChoice, () => void] {
  const [theme, setTheme] = useState<ThemeChoice>(() => {
    try {
      const saved = localStorage.getItem('li-theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // storage blocked: fall through to OS preference
    }
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches
      ? 'light'
      : 'dark';
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('li-theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);
  return [theme, () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))];
}

export function ThemeToggle({ theme, onToggle }: { theme: ThemeChoice; onToggle: () => void }) {
  return (
    <button
      type="button"
      className="btn btn-icon"
      onClick={onToggle}
      aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      title={theme === 'dark' ? 'Light theme' : 'Dark theme'}
    >
      {theme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
    </button>
  );
}
