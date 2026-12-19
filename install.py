"""自作タブを VS Code に入れる。Google の実行ファイルは PM の外に置く。"""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from urllib.request import urlopen
from zipfile import ZipFile, ZIP_DEFLATED
from xml.sax.saxutils import escape

HERE = Path(__file__).resolve().parent
BASE = Path(os.environ["LOCALAPPDATA"]) / "GeminiTabs"
BIN = BASE / "bin" / "agy.exe"
CODE = shutil.which("code.cmd")
META = json.loads((HERE / "package.json").read_text(encoding="utf8"))
ID = META["publisher"] + "." + META["name"]
MANIFEST = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/windows_amd64.json"

def cli_version(exe):
    result = subprocess.run([str(exe), "--version"], capture_output=True, text=True,
                            timeout=15, check=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return result.stdout.strip()


def setup_cli():
    # Always consult the official manifest, including when an older binary exists.
    with urlopen(MANIFEST, timeout=30) as r:
        data = json.load(r)
    from urllib.parse import urlparse
    import re
    target = urlparse(data["url"])
    if target.scheme != "https" or target.netloc != "storage.googleapis.com" or not target.path.startswith("/antigravity-public/"):
        raise ValueError("Google の配布先が変わりました")
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", data["version"]) or not re.fullmatch(r"[0-9a-fA-F]{128}", data["sha512"]):
        raise ValueError("配布情報の形式を確認できません")
    if BIN.exists():
        signature(BIN)
        if cli_version(BIN) == data["version"]:
            return
    BIN.parent.mkdir(parents=True, exist_ok=True)
    stage = BIN.with_suffix(".part.exe")
    try:
        with urlopen(data["url"], timeout=120) as r, stage.open("wb") as out:
            shutil.copyfileobj(r, out)
        with stage.open("rb") as f:
            if hashlib.file_digest(f, "sha512").hexdigest().lower() != data["sha512"].lower():
                raise ValueError("配布元の検証値と一致しません")
        signature(stage)
        if cli_version(stage) != data["version"]:
            raise ValueError("配布元の版と一致しません")
        # Replace only after all checks. If a running CLI locks the file, retain it.
        stage.replace(BIN)
    finally:
        stage.unlink(missing_ok=True)


def signature(exe):
    subprocess.run([shutil.which("pwsh.exe") or "powershell.exe","-NoProfile","-NonInteractive","-Command",
        "$s=Get-AuthenticodeSignature -LiteralPath $env:GEMINI_TABS_EXE; "
        "if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch '^CN=Google LLC,') {exit 1}"],
        env={**os.environ, "GEMINI_TABS_EXE":str(exe)},check=True)

def build():
    BASE.mkdir(parents=True,exist_ok=True)
    vsix = BASE / f"{ID}-{META['version']}.vsix"
    manifest = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
<Metadata>
<Identity Language="ja-JP" Id="{META['name']}" Version="{META['version']}" Publisher="{META['publisher']}"/>
<DisplayName>{escape(META['displayName'])}</DisplayName>
<Description xml:space="preserve">{escape(META['description'])}</Description>
<Categories>Other</Categories>
<Properties>
<Property Id="Microsoft.VisualStudio.Code.Engine" Value="{META['engines']['vscode']}"/>
<Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="ui"/>
</Properties></Metadata>
<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation>
<Dependencies/><Assets>
<Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
</Assets></PackageManifest>"""
    types = {"json":"application/json","js":"application/javascript","css":"text/css","py":"text/plain",
             "svg":"image/svg+xml","vsixmanifest":"text/xml"}
    content = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+''.join(
        f'<Default Extension="{k}" ContentType="{value}"/>' for k,value in types.items())+'</Types>'
    with ZipFile(vsix, "w", compression=ZIP_DEFLATED) as z:
        z.writestr("extension.vsixmanifest",manifest)
        z.writestr("[Content_Types].xml",content)
        for f in ("package.json","extension.js","agent.js","account.js","account-panel.js","audit.js","activity.js","flow.js","attachments.js","desktop.js","window_tools.py","media-input.js","media/mono.svg","media/spark.svg","media/chat.js","media/format.js","media/chat.css"):
            z.write(HERE/f,"extension/"+f)
    return vsix

if __name__ == "__main__":
    if not CODE:
        raise SystemExit("VS Code が見つかりません")
    if "--restore" in sys.argv:
        subprocess.run([CODE,"--uninstall-extension",ID],check=True)
    else:
        try:
            setup_cli()
        except PermissionError:
            if not BIN.exists():
                raise
            print("注意: agy.exe が使用中のため既存の署名済み CLI を維持して拡張を更新します。", flush=True)
        file=build()
        print(file, flush=True)
        if "--package" not in sys.argv:
            subprocess.run([CODE,"--install-extension",str(file),"--force"],check=True)
