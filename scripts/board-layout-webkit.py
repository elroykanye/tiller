#!/usr/bin/env python3
"""Measure the Board header harness (web/layout-check) in WebKitGTK, the engine the desktop app renders with (wry).

Usage: board-layout-webkit.py <url> <width> <height> [frame.png] [then-width]
With then-width, the window is resized to it after the first reading and read again (the result has "before").
Run it on a private X display (scripts/check-board-layout.mjs starts one); it never touches the person's screen.
Prints one JSON line: the harness's measurements, or {"error": ...}.
"""
import json
import sys

import gi

gi.require_version('Gtk', '3.0')
gi.require_version('WebKit2', '4.1')
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

url, width, height = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
frame = sys.argv[4] if len(sys.argv) > 4 and sys.argv[4] else None
then = int(sys.argv[5]) if len(sys.argv) > 5 else None
result = {'error': 'timed out'}

win = Gtk.OffscreenWindow()
win.set_default_size(width, height)
view = WebKit2.WebView()
view.set_size_request(width, height)
win.add(view)
win.show_all()

POLL = """(() => {
  if (window.__openBoard && !document.querySelector('.c-team-bud em')) window.__openBoard();
  if (!window.__boardHeader || !document.querySelector('.c-team-bud em') || document.fonts.status !== 'loaded') return null;
  return JSON.stringify(window.__boardHeader());
})()"""
tries = {'n': 0}


def finish(value):
    global result, then
    if then:
        # Narrow the window as a person does, then read again once the layout settles.
        result = {'before': value}
        win.set_default_size(then, height)
        view.set_size_request(then, height)
        win.resize(then, height)
        view.queue_resize()
        then = None
        tries.pop('last', None)
        GLib.timeout_add(300, poll)
        return
    result = {**value, 'before': result['before']} if 'before' in result else value
    if frame:
        view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, saved)
    else:
        Gtk.main_quit()


def saved(_view, task):
    surface = view.get_snapshot_finish(task)
    surface.write_to_png(frame)
    Gtk.main_quit()


def polled(_view, task):
    try:
        value = view.evaluate_javascript_finish(task)
        text = None if value.is_null() or value.is_undefined() else value.to_string()
    except GLib.Error as e:
        text = None
        result['last'] = str(e)
    if text:
        # Two equal readings 300 ms apart: the layout has settled.
        if tries.get('last') == text:
            finish(json.loads(text))
            return
        tries['last'] = text
    tries['n'] += 1
    if tries['n'] > 100:
        Gtk.main_quit()
        return
    GLib.timeout_add(300, poll)


def poll():
    view.evaluate_javascript(POLL, -1, None, None, None, polled)
    return False


view.load_uri(url)
GLib.timeout_add(500, poll)
GLib.timeout_add_seconds(60, Gtk.main_quit)
Gtk.main()
print(json.dumps(result))
