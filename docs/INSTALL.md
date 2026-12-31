# Install Jackalope

For Windows. Pick the one line that describes you:

- [I have never installed it](#first-time-install)
- [I have it and want the new version](#update)
- [I want to reinstall it (fresh program files, keep my stuff)](#reinstall)
- [I want to start completely over](#start-over)

## First-time install

1. Open the [latest release](https://github.com/Thoughtformer/jackalope/releases/latest).
2. Download the file whose name ends in `win-x64.zip`.
3. Right-click the ZIP, choose **Properties**, tick **Unblock** if you see it, then **OK**.
4. Right-click the ZIP and choose **Extract All**. Pick a folder you will keep, for example `C:\Jackalope`. Do not run it from inside the ZIP.
5. Open that folder and double-click **`Jackalope.Desktop.exe`**.
6. If Windows says it protected your PC, click **More info**, then **Run anyway**. The app is not code-signed yet. If nothing opens, or Windows blocks it without a **Run anyway** choice, **Smart App Control** is on (Windows Security → App & browser control). It refuses every unsigned app, so the desktop app cannot run on that PC until Jackalope is signed.
7. Setup suggests a team. Click **Start working**. Done.

You do not need to install Node.js or PowerShell 7; both are inside the ZIP. To keep the app handy, right-click its taskbar button while it runs and choose **Pin to taskbar**.

## Update

**Easiest:** open **Settings → About & Updates → Check now → Update now**, then **Restart to update**. This works on ZIP installs from version 0.5.1 on. It restarts your open agent terminals, so finish what they are doing first.

**By hand** (version 0.4.0 or older, or if the button is not there):

1. Close Jackalope. Check the tray icon near the clock too.
2. Copy the `.jackalope` folder inside your Jackalope folder somewhere safe.
3. Download the new ZIP and extract it **into the same Jackalope folder**. Choose **Replace the files**.
4. Open `Jackalope.Desktop.exe`.

## Reinstall

Use this if the app is broken. Your projects, layouts and chat sign-ins live in the `.jackalope` folder inside your Jackalope folder, so keep it.

1. Close Jackalope, including the tray icon.
2. Rename your Jackalope folder, for example to `Jackalope-old`.
3. Follow [First-time install](#first-time-install) steps 1 to 4, using the original folder name. Do not open the app yet.
4. Copy `.jackalope` from `Jackalope-old` into the new folder.
5. Open `Jackalope.Desktop.exe`. When everything looks right, delete `Jackalope-old`.

`.jackalope` is hidden in some setups: in File Explorer choose **View → Show → Hidden items**.

## Start over

Follow [Reinstall](#reinstall) but skip step 4. You get first-run setup again and sign in to web chats again. Your own project folders are not touched, and neither are your agents (Claude Code, Codex and so on) or their sign-ins.

## Check your download (optional)

Download `SHA256SUMS.txt` next to the ZIP, then in PowerShell, from your Downloads folder:

```powershell
Get-FileHash .\jackalope-v*-win-x64.zip -Algorithm SHA256
```

The long code shown must match the one in `SHA256SUMS.txt`.

## Running from the source code instead

Needs Git, PowerShell 7 and Node.js 24 or newer.

First time:

```powershell
git clone https://github.com/Thoughtformer/jackalope.git
cd jackalope
pwsh -NoProfile -File desktop\build.ps1
pwsh -NoProfile -File "desktop\Open JACKALOPE.ps1"
```

Updating (close Jackalope first):

```powershell
git checkout main
git pull --ff-only origin main
pwsh -NoProfile -File desktop\build.ps1
```
