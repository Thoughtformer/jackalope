import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  HTBOTTOM,
  HTBOTTOMLEFT,
  HTBOTTOMRIGHT,
  HTCAPTION,
  HTCLIENT,
  HTLEFT,
  HTMAXBUTTON,
  HTRIGHT,
  HTTOP,
  HTTOPLEFT,
  HTTOPRIGHT,
  hitTestChrome,
  measureChromeRects,
  scaleRect,
} from '../public/window-chrome.mjs';
import { removeTemp } from './remove-temp.mjs';

test('measureChromeRects scales rects by DPR, excludes maxButton from noDrag, and skips hidden controls', () => {
  const mkEl = (rect, hidden = false) => ({ hidden, getBoundingClientRect: () => rect });
  const navBtn = mkEl({ left: 120, top: 4, right: 200, bottom: 34 });
  const minBtn = mkEl({ left: 868, top: 0, right: 912, bottom: 38 });
  const maxBtn = mkEl({ left: 912, top: 0, right: 956, bottom: 38 });
  const closeBtn = mkEl({ left: 956, top: 0, right: 1000, bottom: 38 });
  const hiddenBtn = mkEl({ left: 300, top: 4, right: 360, bottom: 34 }, true);
  const masthead = {
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1000, bottom: 38 }),
    querySelectorAll: () => [navBtn, minBtn, maxBtn, closeBtn, hiddenBtn],
  };

  const measured = measureChromeRects({ masthead, maxButton: maxBtn, dpr: 1.5 });
  assert.deepEqual(measured.titleBar, { left: 0, top: 0, right: 1500, bottom: 57 });
  assert.deepEqual(measured.maxButton, { left: 1368, top: 0, right: 1434, bottom: 57 });
  assert.equal(measured.noDrag.length, 3);
  assert.deepEqual(measured.noDrag[0], { left: 180, top: 6, right: 300, bottom: 51 });
  assert.deepEqual(measured.noDrag[1], { left: 1302, top: 0, right: 1368, bottom: 57 });
  assert.deepEqual(measured.noDrag[2], { left: 1434, top: 0, right: 1500, bottom: 57 });
  assert.equal(scaleRect({ left: 10, top: 10, right: 10, bottom: 20 }, 2), null);
});

test('hitTestChrome maps resize edges, maximize button, caption drag area, and interactive controls', () => {
  const size = { width: 1000, height: 700 };
  const chrome = {
    titleBar: { left: 0, top: 0, right: 1000, bottom: 38 },
    maxButton: { left: 912, top: 0, right: 956, bottom: 38 },
    noDrag: [
      { left: 120, top: 4, right: 200, bottom: 34 },
      { left: 868, top: 0, right: 912, bottom: 38 },
      { left: 956, top: 0, right: 1000, bottom: 38 },
    ],
  };

  // Normal window resize edges and corners
  assert.equal(hitTestChrome({ x: 2, y: 2 }, size, { maximized: false, grip: 6, chrome }), HTTOPLEFT);
  assert.equal(hitTestChrome({ x: 997, y: 2 }, size, { maximized: false, grip: 6, chrome }), HTTOPRIGHT);
  assert.equal(hitTestChrome({ x: 2, y: 697 }, size, { maximized: false, grip: 6, chrome }), HTBOTTOMLEFT);
  assert.equal(hitTestChrome({ x: 997, y: 697 }, size, { maximized: false, grip: 6, chrome }), HTBOTTOMRIGHT);
  assert.equal(hitTestChrome({ x: 500, y: 2 }, size, { maximized: false, grip: 6, chrome }), HTTOP);
  assert.equal(hitTestChrome({ x: 2, y: 300 }, size, { maximized: false, grip: 6, chrome }), HTLEFT);
  assert.equal(hitTestChrome({ x: 997, y: 300 }, size, { maximized: false, grip: 6, chrome }), HTRIGHT);
  assert.equal(hitTestChrome({ x: 500, y: 697 }, size, { maximized: false, grip: 6, chrome }), HTBOTTOM);

  // Title bar regions (normal)
  assert.equal(hitTestChrome({ x: 930, y: 20 }, size, { maximized: false, grip: 6, chrome }), HTMAXBUTTON);
  assert.equal(hitTestChrome({ x: 400, y: 20 }, size, { maximized: false, grip: 6, chrome }), HTCAPTION);
  assert.equal(hitTestChrome({ x: 150, y: 20 }, size, { maximized: false, grip: 6, chrome }), HTCLIENT);
  assert.equal(hitTestChrome({ x: 890, y: 20 }, size, { maximized: false, grip: 6, chrome }), HTCLIENT);
  assert.equal(hitTestChrome({ x: 970, y: 20 }, size, { maximized: false, grip: 6, chrome }), HTCLIENT);
  assert.equal(hitTestChrome({ x: 500, y: 200 }, size, { maximized: false, grip: 6, chrome }), HTCLIENT);

  // Maximized window disables resize grips so top edge hits caption / max button cleanly
  assert.equal(hitTestChrome({ x: 500, y: 1 }, size, { maximized: true, grip: 6, chrome }), HTCAPTION);
  assert.equal(hitTestChrome({ x: 930, y: 1 }, size, { maximized: true, grip: 6, chrome }), HTMAXBUTTON);
  assert.equal(hitTestChrome({ x: 970, y: 1 }, size, { maximized: true, grip: 6, chrome }), HTCLIENT);
});

test('C# WindowChromeHitTest compiles and passes HT mapping, negative multi-monitor coords, and native-frame flag', { skip: process.platform !== 'win32' }, async () => {
  const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jackalope-chrome-test-'));
  try {
    const runnerCs = path.join(dir, 'Runner.cs');
    const runnerExe = path.join(dir, 'Runner.exe');
    await fs.writeFile(runnerCs, `
using System;
using System.Drawing;

static class Runner {
  static void Check(int actual, int expected, string name) {
    if (actual != expected) throw new Exception(name + ": expected " + expected + ", got " + actual);
  }
  static void CheckBool(bool actual, bool expected, string name) {
    if (actual != expected) throw new Exception(name + ": expected " + expected + ", got " + actual);
  }
  static int Main() {
    var size = new Size(1000, 700);
    var chrome = new ChromeRects {
      TitleBar = Rectangle.FromLTRB(0, 0, 1000, 38),
      MaxButton = Rectangle.FromLTRB(912, 0, 956, 38),
      NoDrag = new[] {
        Rectangle.FromLTRB(120, 4, 200, 34),
        Rectangle.FromLTRB(868, 0, 912, 38),
        Rectangle.FromLTRB(956, 0, 1000, 38),
      },
    };
    Check(WindowChromeHitTest.HitTest(new Point(2, 2), size, false, 6, chrome), WindowChromeHitTest.HTTOPLEFT, "top-left");
    Check(WindowChromeHitTest.HitTest(new Point(997, 2), size, false, 6, chrome), WindowChromeHitTest.HTTOPRIGHT, "top-right");
    Check(WindowChromeHitTest.HitTest(new Point(500, 2), size, false, 6, chrome), WindowChromeHitTest.HTTOP, "top");
    Check(WindowChromeHitTest.HitTest(new Point(2, 300), size, false, 6, chrome), WindowChromeHitTest.HTLEFT, "left");
    Check(WindowChromeHitTest.HitTest(new Point(997, 300), size, false, 6, chrome), WindowChromeHitTest.HTRIGHT, "right");
    Check(WindowChromeHitTest.HitTest(new Point(500, 697), size, false, 6, chrome), WindowChromeHitTest.HTBOTTOM, "bottom");
    Check(WindowChromeHitTest.HitTest(new Point(2, 697), size, false, 6, chrome), WindowChromeHitTest.HTBOTTOMLEFT, "bottom-left");
    Check(WindowChromeHitTest.HitTest(new Point(997, 697), size, false, 6, chrome), WindowChromeHitTest.HTBOTTOMRIGHT, "bottom-right");
    Check(WindowChromeHitTest.HitTest(new Point(930, 20), size, false, 6, chrome), WindowChromeHitTest.HTMAXBUTTON, "max-btn");
    Check(WindowChromeHitTest.HitTest(new Point(400, 20), size, false, 6, chrome), WindowChromeHitTest.HTCAPTION, "caption");
    Check(WindowChromeHitTest.HitTest(new Point(150, 20), size, false, 6, chrome), WindowChromeHitTest.HTCLIENT, "nav-btn");
    Check(WindowChromeHitTest.HitTest(new Point(500, 1), size, true, 6, chrome), WindowChromeHitTest.HTCAPTION, "max-top-caption");
    Check(WindowChromeHitTest.HitTest(new Point(930, 1), size, true, 6, chrome), WindowChromeHitTest.HTMAXBUTTON, "max-top-maxbtn");

    // Negative multi-monitor coordinates packed into LPARAM
    int negX = -500;
    int negY = -120;
    IntPtr lp = new IntPtr(((negY & 0xFFFF) << 16) | (negX & 0xFFFF));
    var unpacked = WindowChromeHitTest.UnpackScreenPoint(lp);
    Check(unpacked.X, negX, "negX");
    Check(unpacked.Y, negY, "negY");

    CheckBool(WindowChromeHitTest.IsNativeFrameEnabled("1"), true, "native=1");
    CheckBool(WindowChromeHitTest.IsNativeFrameEnabled(" 1 "), true, "native=trimmed-1");
    CheckBool(WindowChromeHitTest.IsNativeFrameEnabled("0"), false, "native=0");
    CheckBool(WindowChromeHitTest.IsNativeFrameEnabled(null), false, "native=null");
    return 0;
  }
}
`, 'utf8');
    execFileSync(csc, [
      '/nologo',
      '/target:exe',
      '/platform:x64',
      `/out:${runnerExe}`,
      '/reference:System.Drawing.dll',
      path.resolve('desktop/WindowChromeHitTest.cs'),
      runnerCs,
    ], { stdio: 'pipe' });
    execFileSync(runnerExe, [], { stdio: 'pipe' });
  } finally {
    await removeTemp(dir);
  }
});
