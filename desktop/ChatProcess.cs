using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

// Ties a docked chat's browser to Jackalope through a Windows job: when the job handle closes, Windows ends
// the browser. That also covers a crash, because Windows closes the handles of a process that is gone.
public sealed class ChatProcess
{
    const uint KillOnClose = 0x2000;
    // Only the browser itself joins the job, so an app opened from a chat is not ended with it.
    // The browser's own helper processes end by themselves when it does.
    const uint SilentBreakaway = 0x1000;
    readonly Process process;
    IntPtr job;

    public ChatProcess(int pid)
    {
        try { process = Process.GetProcessById(pid); } catch (ArgumentException) { return; }
        job = CreateJobObject(IntPtr.Zero, null);
        var limits = new ExtendedLimits();
        limits.Basic.LimitFlags = KillOnClose | SilentBreakaway;
        try {
            if (SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits))) AssignProcessToJobObject(job, process.Handle);
        } catch (InvalidOperationException) {} // It has already ended.
        catch (System.ComponentModel.Win32Exception) {}
    }

    public bool Running { get { try { return process != null && !process.HasExited; } catch (System.ComponentModel.Win32Exception) { return false; } } }

    public bool WaitForExit(int milliseconds) { return !Running || process.WaitForExit(Math.Max(0, milliseconds)); }

    public void Kill()
    {
        if (job != IntPtr.Zero) CloseHandle(job);
        job = IntPtr.Zero;
    }

    // Leaves time to save its sign-in, then ends it. A page the user opened from the chat, still on screen, keeps it alive.
    public async void KillWhenDone(Func<int, bool> hasVisibleWindow, int graceMs = 5000)
    {
        do await Task.Delay(graceMs); while (Running && hasVisibleWindow(process.Id));
        Kill();
    }

    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits { public long ProcessTime, JobTime; public uint LimitFlags; public UIntPtr MinimumSet, MaximumSet; public uint ActiveProcesses; public UIntPtr Affinity; public uint Priority, Scheduling; }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits { public BasicLimits Basic; public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes; public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob; }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr security, string name);
    [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int size);
    [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
}
