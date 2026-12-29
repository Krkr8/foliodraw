# Installing FolioDraw

Download the file for your system from the [newest release](https://github.com/Krkr8/foliodraw/releases/latest). Each of them updates itself later: FolioDraw tells you about a new version, and you decide when to install it.

## Windows

Windows 10 or later, 64-bit.

1. Open `FolioDraw-…-x64-setup.exe`.
2. Windows may say **Windows protected your PC**. FolioDraw isn't signed with a paid certificate, so Windows doesn't know its publisher. Choose **More info**, then **Run anyway**.
3. FolioDraw installs for your user and starts. You don't need administrator rights.

To remove it, open **Settings > Apps > Installed apps**, and uninstall FolioDraw.

## Linux: AppImage

One file that runs without installing. For 64-bit Intel and AMD computers.

1. Put `FolioDraw-…-x86_64.AppImage` where you want to keep it, for example in `~/Applications`. It updates itself in that place.
2. Allow it to run: **Properties > Executable as Program**, or

   ```bash
   chmod +x FolioDraw-*.AppImage
   ```

3. Open it.

If nothing happens, your system may lack FUSE, which AppImages use. Install it (`sudo apt install libfuse2t64` on Ubuntu 24.04, `sudo dnf install fuse-libs` on Fedora) or use the tar.gz.

To remove it, delete the file.

## Linux: tar.gz

Installs FolioDraw for your user, with an entry in the apps menu. No administrator rights are needed.

```bash
tar -xzf foliodraw-*-linux-x64.tar.gz
./foliodraw-*-linux-x64/install.sh
```

Open it from the apps menu, or run `foliodraw`. To remove it, run the same script with `--remove`.

## Checking a download

Every release has a `SHA256SUMS` file. This compares your download with it:

```bash
sha256sum --check --ignore-missing SHA256SUMS
```

In-app updates check this by themselves, along with the list's signature. [How updates work](updates.md) has the details.

## Where your files are

Your whiteboards are in the folder you chose at the first start, by default `Documents/FolioDraw`. Settings are in `%APPDATA%\FolioDraw` on Windows and `~/.config/FolioDraw` on Linux. Updating or removing FolioDraw doesn't touch your whiteboards.

### With a sync program

You can keep that folder in Syncthing, OneDrive, Dropbox or similar. FolioDraw notices when a file changes while a whiteboard is open and combines both versions; the other version also goes into the whiteboard's history.

There's one known limit: if the other program changes a whiteboard's file in the same millisecond in which FolioDraw saves that whiteboard, its change is overwritten. What you draw in FolioDraw isn't affected. To be safe, don't draw on the same whiteboard on two computers at once.
