"""Gemini タブのローカル補助。要求ごとの処理だけ行い、常駐させない。"""
import base64
import ctypes
import io
import json
import os
import sys
import time

def relay(pipe):
    # ACP launches this short-lived MCP stdio adapter. The extension owns consent.
    if not pipe.startswith('\\\\.\\pipe\\gemini-tabs-') or len(pipe)>128:
        raise ValueError('接続先が不正です')
    with open(pipe, 'r+b', buffering=0) as stream:
        reader=io.BufferedReader(stream)
        for line in sys.stdin.buffer:
            if len(line)>65536: break
            stream.write(line)
            reply=reader.readline()
            if not reply: break
            if reply.strip():
                sys.stdout.buffer.write(reply)
                sys.stdout.buffer.flush()

if __name__=='__main__' and sys.argv[1:2]==['relay']:
    relay(sys.argv[2])
    sys.exit(0)

import win32gui as gui
import win32ui
import win32process
import win32clipboard as clip
from PIL import Image, ImageGrab, ImageDraw
from ctypes import wintypes

user=ctypes.windll.user32
user.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
def window(hwnd):
    if not gui.IsWindowVisible(hwnd) or gui.IsIconic(hwnd):return
    title=gui.GetWindowText(hwnd).strip()
    if not title or gui.GetClassName(hwnd) in ('Shell_TrayWnd','Progman','WorkerW'):return
    x,y,r,b=gui.GetWindowRect(hwnd)
    if r-x<80 or b-y<60:return
    cloaked=wintypes.DWORD()
    ctypes.windll.dwmapi.DwmGetWindowAttribute(wintypes.HWND(hwnd),14,ctypes.byref(cloaked),4)
    if cloaked.value:return
    return dict(hwnd=hwnd,pid=win32process.GetWindowThreadProcessId(hwnd)[1],
                title=title[:180],width=r-x,height=b-y)
def windows():
    out=[]
    def visit(h,_):
        try:
            item=window(h)
            if item:out.append(item)
        except Exception:pass
        return True
    gui.EnumWindows(visit,None)
    return out
def check(t):
    item=window(t['hwnd'])
    if not item or item['pid']!=t['pid']:
        raise ValueError('対象の窓が閉じたか最小化されました。再選択してください。')
    if item['width']*item['height']>32000000:raise ValueError('対象の窓が大きすぎます。')
    return item
def capture(t):
    info=check(t)
    h,w,b=info['hwnd'],info['width'],info['height']
    dc=gui.GetWindowDC(h)
    src=win32ui.CreateDCFromHandle(dc)
    mem=src.CreateCompatibleDC()
    bitmap=win32ui.CreateBitmap()
    try:
        bitmap.CreateCompatibleBitmap(src,w,b)
        old=mem.SelectObject(bitmap)
        ok=user.PrintWindow(wintypes.HWND(h),wintypes.HDC(mem.GetSafeHdc()),2)
        if not ok:raise ValueError('この窓は撮影できません。Win+Shift+S で範囲を選んで貼り付けてください。')
        img=Image.frombuffer('RGB',(w,b),bitmap.GetBitmapBits(True),'raw','BGRX',0,1).copy()
        if img.getbbox() is None:raise ValueError('画面を取得できません。Win+Shift+S で切り取ってください。')
        mem.SelectObject(old)
        return img
    finally:
        mem.DeleteDC();src.DeleteDC();gui.ReleaseDC(h,dc);gui.DeleteObject(bitmap.GetHandle())
def encode(im,fmt='PNG',edge=1920):
    im=im.convert('RGB')
    im.thumbnail((edge,edge),Image.Resampling.LANCZOS)
    out=io.BytesIO();im.save(out,fmt,quality=88)
    return base64.b64encode(out.getvalue()).decode('ascii')
def screenshot(target):
    im=capture(target)
    im.thumbnail((1600,1600),Image.Resampling.LANCZOS)
    return dict(data=encode(im,'JPEG'),width=im.width,height=im.height,
                preview='data:image/jpeg;base64,'+encode(im,'JPEG',650))
def paste():
    clip.OpenClipboard()
    try:
        if clip.IsClipboardFormatAvailable(15):
            return {'paths':list(clip.GetClipboardData(15))[:6]}
        if not any(clip.IsClipboardFormatAvailable(x) for x in (2,8,17)):
            raise ValueError('画像またはファイルをコピーしてください。文章は Ctrl+V で貼り付けます。')
    finally:clip.CloseClipboard()
    obj=ImageGrab.grabclipboard()
    if not isinstance(obj,Image.Image):raise ValueError('クリップボードの画像を取得できません。')
    return {'data':encode(obj)}
def pointer(req):
    t=req['target'];action=req['action']
    if action not in ('move','click','double_click','right_click','scroll_up','scroll_down'):
        raise ValueError('未対応のマウス操作です。')
    im=capture(t)
    orig=im.size
    im.thumbnail((1600,1600),Image.Resampling.LANCZOS)
    x,y=req['x'],req['y']
    if (im.width,im.height)!=(req['width'],req['height']) or not (0<=x<im.width and 0<=y<im.height):
        raise ValueError('表示範囲が変わりました。もう一度撮影してください。')
    patch=im.crop((max(0,x-30),max(0,y-22),min(im.width,x+30),min(im.height,y+22)))
    sample=base64.b64encode(patch.resize((16,12)).tobytes()).decode()
    if req['cmd']=='mark':
        draw=ImageDraw.Draw(im)
        for size,color in [(16,'white'),(13,'red')]:
            draw.ellipse((x-size,y-size,x+size,y+size),outline=color,width=3)
        draw.line((x-24,y,x+24,y),fill='red',width=2);draw.line((x,y-24,x,y+24),fill='red',width=2)
        return {'preview':'data:image/jpeg;base64,'+encode(im,'JPEG',900),'sample':sample}
    if sample!=req.get('sample'):raise ValueError('許可後に操作箇所が変化しました。再確認してください。')
    h=t['hwnd'];check(t)
    try:gui.SetForegroundWindow(h)
    except Exception:pass
    time.sleep(.16)
    left,top,right,bottom=gui.GetWindowRect(h)
    if (right-left,bottom-top)!=orig or gui.GetForegroundWindow()!=h:
        raise ValueError('対象の窓を前面にできません。操作は中止しました。')
    pt=(left+int(x*orig[0]/im.width),top+int(y*orig[1]/im.height))
    def verify():
        found=gui.WindowFromPoint(pt)
        if gui.GetForegroundWindow()!=h or gui.GetAncestor(found,2)!=h:
            raise ValueError('他の窓が重なっています。操作を止めました。')
    verify()
    if not user.SetCursorPos(*pt):raise ValueError('カーソルを移動できません。')
    if action=='move':return {'ok':True}
    for _ in range(2 if action=='double_click' else 1):
        verify()
        if gui.GetCursorPos()!=pt:raise ValueError('カーソルが移動したため操作を止めました。')
        if action.startswith('scroll'):
            user.mouse_event(0x800,0,0,360 if action=='scroll_up' else -360,0)
        else:
            down,up=(8,16) if action=='right_click' else (2,4)
            user.mouse_event(down,0,0,0,0);user.mouse_event(up,0,0,0,0)
        time.sleep(.055)
    return {'ok':True}
def main(r):
    if r['cmd']=='list':return windows()
    if r['cmd']=='capture':return screenshot(r['target'])
    if r['cmd']=='paste':return paste()
    if r['cmd'] in ('mark','apply'):return pointer(r)
    raise ValueError('不明な操作です。')
if __name__=='__main__':
    try:print(json.dumps(main(json.load(sys.stdin)),ensure_ascii=False))
    except Exception as e:print(json.dumps({'error':str(e)[:200]},ensure_ascii=False))
