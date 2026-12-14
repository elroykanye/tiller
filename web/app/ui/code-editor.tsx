'use client';

import { useEffect, useRef, useState } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { languages } from '@codemirror/language-data';
import { LanguageDescription } from '@codemirror/language';
import { request } from '../../lib/runner';
import { MessageMarkdown } from './message-markdown';
import { Button } from '@mantine/core';

type EditorFile = { text: string; version: string; line_ending: string };

/** Edits a project file using the server's optimistic-concurrency version. */
export function CodeEditor({ project, path, onDirtyChange, onSelection, initialLine, navigationKey }: { project: string; path: string; onDirtyChange?: (dirty: boolean) => void; onSelection?: (action: string, path: string, text: string, fromLine: number, toLine: number) => void; initialLine?: number | null; navigationKey?: number }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const version = useRef('');
  const saved = useRef('');
  const generation = useRef(0);
  const saving = useRef(false);
  const [dirty, setDirty] = useState(false);
  const dirtyChange = useRef(onDirtyChange);
  dirtyChange.current = onDirtyChange;
  const markDirty = (value: boolean) => { setDirty(value); dirtyChange.current?.(value); };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [preview, setPreview] = useState(() => /\.(md|markdown)$/i.test(path));
  const [content, setContent] = useState('');
  const [selection, setSelection] = useState<{ text: string; fromLine: number; toLine: number } | null>(null);
  const [line, setLine] = useState('');
  const [showLine, setShowLine] = useState(false);
  const save = useRef<() => void>(() => {});

  save.current = () => {
    if (!view.current || saving.current || !version.current) return;
    const text = view.current.state.sliceDoc();
    if (text === saved.current) return;
    const currentGeneration = generation.current;
    saving.current = true;
    setBusy(true);
    setError(null);
    void request<EditorFile>(`projects/${project}/editor`, { path, version: version.current, text })
      .then((result) => {
        if (generation.current !== currentGeneration) return;
        version.current = result.version;
        saved.current = text;
        markDirty(view.current?.state.sliceDoc() !== text);
      })
      .catch((failure: unknown) => { if (generation.current === currentGeneration) setError(failure instanceof Error ? failure.message : String(failure)); })
      .finally(() => { if (generation.current === currentGeneration) { saving.current = false; setBusy(false); } });
  };

  useEffect(() => {
    let active = true;
    generation.current += 1;
    saving.current = false;
    setBusy(false);
    setLoaded(false);
    setPreview(/\.(md|markdown)$/i.test(path));
    setContent('');
    setSelection(null);
    setError(null);
    markDirty(false);
    version.current = '';
    void request<EditorFile>(`projects/${project}/editor?${new URLSearchParams({ path })}`)
      .then(async (file) => {
        const language = LanguageDescription.matchFilename(languages, path);
        const support = language ? await language.load() : null;
        if (!active || !host.current) return;
        version.current = file.version;
        saved.current = file.text;
        setContent(file.text);
        view.current = new EditorView({
          parent: host.current,
          state: EditorState.create({ doc: file.text, extensions: [
            basicSetup,
            // The fold markers' native title tooltips are off; the prototype has no native tooltips (tour text flag).
            EditorState.phrases.of({ 'Fold line': '', 'Unfold line': '' }),
            EditorState.lineSeparator.of(file.line_ending === '\r\n' ? '\r\n' : '\n'),
            EditorView.contentAttributes.of({ 'aria-label': `Editing ${path}` }),
            EditorView.updateListener.of((update) => {
              if (update.docChanged) { const text = update.state.sliceDoc(); setContent(text); markDirty(text !== saved.current); }
              if (update.selectionSet || update.docChanged) {
                const range = update.state.selection.main;
                setSelection(range.empty ? null : { text: update.state.sliceDoc(range.from, range.to), fromLine: update.state.doc.lineAt(range.from).number, toLine: update.state.doc.lineAt(Math.max(range.from, range.to - 1)).number });
              }
            }),
            keymap.of([{ key: 'Mod-s', run: () => { save.current(); return true; } }, { key: 'Mod-g', run: () => { setShowLine(true); return true; } }]),
            ...(support ? [support] : []),
          ] }),
        });
        setLoaded(true);
      })
      .catch((failure: unknown) => { if (active) setError(failure instanceof Error ? failure.message : String(failure)); });
    return () => { active = false; generation.current += 1; view.current?.destroy(); view.current = null; };
  }, [project, path]);

  useEffect(() => {
    if (!loaded || !view.current || !Number.isInteger(initialLine) || !initialLine || initialLine < 1) return;
    const number = Math.min(initialLine, view.current.state.doc.lines);
    const position = view.current.state.doc.line(number).from;
    setPreview(false);
    view.current.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: 'center' }) });
    view.current.focus();
  }, [initialLine, navigationKey, loaded]);

  useEffect(() => { if (!preview) view.current?.requestMeasure(); }, [preview]);

  return <section aria-label={`Editor ${path}`} className="c-editor">
    {/* prototype .crumb: the path in quiet type, with this editor's own actions at its end */}
    {/* The file's folders only: its name is on its tab (sweep T12). A preview offers only Edit; Go to line and Save are
        for the editor. */}
    <div className="c-crumb"><span className="c-crumb-path">{path.split('/').slice(0, -1).join(' › ')}{dirty ? ' •' : ''}</span>
      {/\.(md|markdown)$/i.test(path) && <Button variant="default" type="button" disabled={!loaded} onClick={() => setPreview((value) => !value)}>{preview ? 'Edit Markdown' : 'Preview Markdown'}</Button>}
      {!preview && <Button variant="default" type="button" disabled={!loaded} onClick={() => setShowLine(true)}>Go to line</Button>}
      {!preview && <Button variant="default" type="button" disabled={!loaded || !dirty || busy} onClick={() => save.current()}>{busy ? 'Saving…' : 'Save'}</Button>}
    </div>
    {showLine && <form onSubmit={(event) => {
      event.preventDefault();
      const number = Number(line);
      if (!view.current || !Number.isInteger(number) || number < 1 || number > view.current.state.doc.lines) return;
      const position = view.current.state.doc.line(number).from;
      view.current.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: 'center' }) });
      view.current.focus();
      setShowLine(false);
    }}><label>Line <input className="c-field" type="number" min="1" max={view.current?.state.doc.lines} value={line} onChange={(event) => setLine(event.target.value)} /></label>
      <Button variant="default" type="submit">Go</Button><Button variant="default" type="button" onClick={() => setShowLine(false)}>Cancel</Button></form>}
    {selection && onSelection && <div className="c-crow" aria-label="Selection actions">{['Ask', 'Explain', 'Fix', 'Write a test', 'Add to task'].map((action) => <Button variant="default" key={action} type="button" onClick={() => onSelection(action, path, selection.text, selection.fromLine, selection.toLine)}>{action}</Button>)}</div>}
    {error && <p role="alert" className="c-meta">{error}</p>}
    {!loaded && !error && <p className="c-meta">Opening file…</p>}
    <div ref={host} className="c-editor-host" hidden={preview} />
    {preview && loaded && <div className="c-editor-preview"><MessageMarkdown text={content} project={project} sourcePath={path} /></div>}
  </section>;
}
