using System;
using System.Drawing;

internal sealed class ChromeRects
{
    public Rectangle TitleBar;
    public Rectangle MaxButton;
    public Rectangle[] NoDrag = new Rectangle[0];
}

internal static class WindowChromeHitTest
{
    public const int HTCLIENT = 1;
    public const int HTCAPTION = 2;
    public const int HTMAXBUTTON = 9;
    public const int HTLEFT = 10;
    public const int HTRIGHT = 11;
    public const int HTTOP = 12;
    public const int HTTOPLEFT = 13;
    public const int HTTOPRIGHT = 14;
    public const int HTBOTTOM = 15;
    public const int HTBOTTOMLEFT = 16;
    public const int HTBOTTOMRIGHT = 17;

    public static bool IsNativeFrameEnabled(string envValue)
    {
        return String.Equals((envValue ?? "").Trim(), "1", StringComparison.Ordinal);
    }

    public static Point UnpackScreenPoint(IntPtr lParam)
    {
        long raw = lParam.ToInt64();
        int x = (short)(raw & 0xFFFF);
        int y = (short)((raw >> 16) & 0xFFFF);
        return new Point(x, y);
    }

    public static int HitTest(Point clientPoint, Size clientSize, bool isMaximized, int grip, ChromeRects chrome)
    {
        if (clientPoint.X < 0 || clientPoint.Y < 0 || clientPoint.X >= clientSize.Width || clientPoint.Y >= clientSize.Height)
            return HTCLIENT;

        if (!isMaximized && grip > 0) {
            bool left = clientPoint.X < grip;
            bool right = clientPoint.X >= clientSize.Width - grip;
            bool top = clientPoint.Y < grip;
            bool bottom = clientPoint.Y >= clientSize.Height - grip;
            if (top && left) return HTTOPLEFT;
            if (top && right) return HTTOPRIGHT;
            if (bottom && left) return HTBOTTOMLEFT;
            if (bottom && right) return HTBOTTOMRIGHT;
            if (top) return HTTOP;
            if (left) return HTLEFT;
            if (right) return HTRIGHT;
            if (bottom) return HTBOTTOM;
        }

        if (chrome != null) {
            if (!chrome.MaxButton.IsEmpty && chrome.MaxButton.Contains(clientPoint))
                return HTMAXBUTTON;

            if (!chrome.TitleBar.IsEmpty && chrome.TitleBar.Contains(clientPoint)) {
                var noDrag = chrome.NoDrag;
                if (noDrag != null) {
                    for (int i = 0; i < noDrag.Length; i++) {
                        if (!noDrag[i].IsEmpty && noDrag[i].Contains(clientPoint))
                            return HTCLIENT;
                    }
                }
                return HTCAPTION;
            }
        }

        return HTCLIENT;
    }
}
