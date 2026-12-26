// The Windows viewer has no privileged bridge to page JavaScript. Its Node
// process is only for this window. MCP owns an independent read/write handle.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <dwmapi.h>
#include <shlobj.h>
#include <wrl.h>
#include <WebView2.h>
#include <algorithm>
#include <string>
#include <vector>
#include <cstdint>
#include <cwctype>

using Microsoft::WRL::ComPtr;
using Microsoft::WRL::Callback;
using std::wstring;
struct Handle {
  HANDLE h=nullptr;
  Handle()=default;
  Handle(const Handle&)=delete;
  Handle& operator=(const Handle&)=delete;
  void reset(){if(h&&h!=INVALID_HANDLE_VALUE)CloseHandle(h);h=nullptr;}
  ~Handle(){reset();}
};

static bool isFile(const wstring& path){
  DWORD attr=GetFileAttributesW(path.c_str());
  return attr!=INVALID_FILE_ATTRIBUTES && !(attr&FILE_ATTRIBUTE_DIRECTORY);
}
static wstring nodePath(){
  DWORD n=GetEnvironmentVariableW(L"PATH",nullptr,0);
  std::vector<wchar_t> v(n+1);
  if(!n||!GetEnvironmentVariableW(L"PATH",v.data(),n))return {};
  const wstring paths=v.data();
  for(size_t pos=0;pos<paths.size();){
    const auto end=paths.find(L';',pos);
    auto dir=paths.substr(pos,end-pos);
    if(dir.size()>2&&dir.front()==L'"'&&dir.back()==L'"')dir=dir.substr(1,dir.size()-2);
    if(dir.size()>=3&&dir[1]==L':'&&(dir[2]==L'\\'||dir[2]==L'/')){
      if(dir.back()!=L'\\'&&dir.back()!=L'/')dir+=L'\\';
      if(isFile(dir+L"node.exe"))return dir+L"node.exe";
    }
    if(end==wstring::npos) break;
    pos=end+1;
  }
  return {};
}
// Used only to separate window identity and the browser cache per installation.
static wstring installId(const wstring& root){
  uint64_t value=14695981039346656037ull;
  for(auto c:root)value=(value^towlower(c))*1099511628211ull;
  return std::to_wstring(value);
}
static HWND win=nullptr;
static Handle server,inWriter,outReader;
static ComPtr<ICoreWebView2Controller> ctl;
static ComPtr<ICoreWebView2> view;
static wstring invite,base,cache;
static std::string pending;
static bool closing=false,loaded=false,hasError=false,probe=false,verified=false,probing=false;
static constexpr UINT problem=WM_APP+37;
static constexpr UINT_PTR waitReady=1,waitPage=2,review=3;
static constexpr COLORREF green=RGB(16,37,34);
static HBRUSH brush=nullptr;

static int warn(const wchar_t* msg){
  if(probe)return 1;
  MessageBoxW(nullptr,msg,L"GlowOS",MB_OK|MB_ICONWARNING);
  return 1;
}
static void failSoon(){
  if(win&&!closing&&!hasError){hasError=true;PostMessageW(win,problem,0,0);}
}
static bool launch(const wstring& root,const wstring& node,bool check){
  auto script=root+L"\\launch.mjs";
  if(!isFile(script)||node.empty())return false;
  auto cmd=L"\""+node+L"\" \""+script+L"\" "+(check?L"doctor":L"window");
  STARTUPINFOW startup{};startup.cb=sizeof(startup);
  PROCESS_INFORMATION child{};
  Handle inRead,outWrite,discard;
  SECURITY_ATTRIBUTES sa{sizeof(sa),nullptr,TRUE};
  if(!check){
    if(!CreatePipe(&inRead.h,&inWriter.h,&sa,0)||!CreatePipe(&outReader.h,&outWrite.h,&sa,0)
       ||!SetHandleInformation(inWriter.h,HANDLE_FLAG_INHERIT,0)
       ||!SetHandleInformation(outReader.h,HANDLE_FLAG_INHERIT,0))return false;
    discard.h=CreateFileW(L"NUL",GENERIC_WRITE,FILE_SHARE_READ|FILE_SHARE_WRITE,&sa,OPEN_EXISTING,0,nullptr);
    if(discard.h==INVALID_HANDLE_VALUE)return false;
    startup.dwFlags=STARTF_USESTDHANDLES;
    startup.hStdInput=inRead.h;startup.hStdOutput=outWrite.h;startup.hStdError=discard.h;
  }
  if(!CreateProcessW(node.c_str(),cmd.data(),nullptr,nullptr,!check,CREATE_NO_WINDOW,
                     nullptr,root.c_str(),&startup,&child))return false;
  server.h=child.hProcess;
  CloseHandle(child.hThread);
  return true;
}
// Strictly accept one invitation from the private pipe, never one from argv,
// a workspace file, a notification or a different window.
static bool invitation(std::string line){
  if(!line.empty()&&line.back()=='\r')line.pop_back();
  static const std::string start=R"({"url":"http://127.0.0.1:)";
  if(line.compare(0,start.size(),start)!=0||line.size()>124)return false;
  const auto portEnd=line.find("/#",start.size());
  if(portEnd==std::string::npos||portEnd<=start.size()||portEnd-start.size()>5||
     line.size()!=portEnd+2+64+2||line.substr(line.size()-2)!="\"}")return false;
  unsigned port=0;
  for(size_t i=start.size();i<portEnd;++i){
    if(line[i]<'0'||line[i]>'9')return false;
    port=port*10+line[i]-'0';
  }
  if(port<1||port>65535)return false;
  if(line.find_first_not_of("0123456789abcdef",portEnd+2)!=portEnd+2+64)return false;
  const auto address=line.substr(8,line.size()-10);
  invite.assign(address.begin(),address.end());
  base=invite.substr(0,invite.find(L'#'));
  return true;
}

static void resize(){
  if(ctl&&win){RECT r{};GetClientRect(win,&r);ctl->put_Bounds(r);}
}
static void colorFrame(bool dark){
  BOOL flag=dark;
  COLORREF bg=dark?green:RGB(244,240,228),fg=dark?RGB(248,231,188):RGB(23,54,44);
  DwmSetWindowAttribute(win,20,&flag,sizeof(flag));
  DwmSetWindowAttribute(win,35,&bg,sizeof(bg));DwmSetWindowAttribute(win,36,&fg,sizeof(fg));
}
static HRESULT startView(){
  auto done=Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
   [](HRESULT hr,ICoreWebView2Controller* controller)->HRESULT{
     if(closing)return S_OK;
     if(FAILED(hr)||!controller){failSoon();return S_OK;}
     ctl=controller;resize();
     if(FAILED(ctl->get_CoreWebView2(&view))||!view){failSoon();return S_OK;}
     ComPtr<ICoreWebView2Controller2> colored;
     if(SUCCEEDED(ctl.As(&colored)))colored->put_DefaultBackgroundColor({255,16,37,34});
     ComPtr<ICoreWebView2Settings> settings;
     if(SUCCEEDED(view->get_Settings(&settings))){
       settings->put_AreHostObjectsAllowed(FALSE);settings->put_IsStatusBarEnabled(FALSE);
       settings->put_AreDevToolsEnabled(FALSE);settings->put_IsWebMessageEnabled(TRUE);
     }
     EventRegistrationToken t{};
     auto guard=Callback<ICoreWebView2NavigationStartingEventHandler>(
       [](ICoreWebView2*,ICoreWebView2NavigationStartingEventArgs* a)->HRESULT{
         LPWSTR uri=nullptr;a->get_Uri(&uri);
         if(!uri||(base!=uri&&invite!=uri&&wstring(uri).rfind(base+L"?",0)!=0))a->put_Cancel(TRUE);
         CoTaskMemFree(uri);return S_OK;
       });
     if(FAILED(view->add_NavigationStarting(guard.Get(),&t))){failSoon();return S_OK;}
     // The page can select either caption color, nothing else.
     view->add_WebMessageReceived(Callback<ICoreWebView2WebMessageReceivedEventHandler>(
       [](ICoreWebView2*,ICoreWebView2WebMessageReceivedEventArgs* a)->HRESULT{
         LPWSTR from=nullptr,theme=nullptr;
         if(!closing&&SUCCEEDED(a->get_Source(&from))&&from&&wstring(from).rfind(base,0)==0&&
            SUCCEEDED(a->TryGetWebMessageAsString(&theme))&&theme){
           if(wcscmp(theme,L"glow:day")==0)colorFrame(false);
           if(wcscmp(theme,L"glow:night")==0)colorFrame(true);
         }
         CoTaskMemFree(from);CoTaskMemFree(theme);return S_OK;
       }).Get(),&t);
     view->add_NewWindowRequested(Callback<ICoreWebView2NewWindowRequestedEventHandler>(
       [](ICoreWebView2*,ICoreWebView2NewWindowRequestedEventArgs* a)->HRESULT{
         return a->put_Handled(TRUE);
       }).Get(),&t);
     view->add_PermissionRequested(Callback<ICoreWebView2PermissionRequestedEventHandler>(
       [](ICoreWebView2*,ICoreWebView2PermissionRequestedEventArgs* a)->HRESULT{
         return a->put_State(COREWEBVIEW2_PERMISSION_STATE_DENY);
       }).Get(),&t);
     view->add_NavigationCompleted(Callback<ICoreWebView2NavigationCompletedEventHandler>(
       [](ICoreWebView2*,ICoreWebView2NavigationCompletedEventArgs* a)->HRESULT{
         BOOL ok=FALSE;a->get_IsSuccess(&ok);
         if(!ok&&!loaded)failSoon();
         if(ok&&!closing){
           loaded=true;
           if(probe)SetTimer(win,review,100,nullptr);
           else{KillTimer(win,waitPage);ctl->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);}
         }
         return S_OK;
       }).Get(),&t);
     view->add_DocumentTitleChanged(Callback<ICoreWebView2DocumentTitleChangedEventHandler>(
       [](ICoreWebView2* sender,IUnknown*)->HRESULT{
         LPWSTR p=nullptr;
         if(!closing&&SUCCEEDED(sender->get_DocumentTitle(&p))&&p){
           wstring title=p;
           if(title.size()<180&&title.size()>9&&title.substr(title.size()-9)==L" · GlowOS")
             SetWindowTextW(win,title.c_str());
         }
         CoTaskMemFree(p);return S_OK;
       }).Get(),&t);
     view->add_ProcessFailed(Callback<ICoreWebView2ProcessFailedEventHandler>(
       [](ICoreWebView2*,ICoreWebView2ProcessFailedEventArgs* a)->HRESULT{
         COREWEBVIEW2_PROCESS_FAILED_KIND kind;
         if(SUCCEEDED(a->get_ProcessFailedKind(&kind))&&
            (kind==COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED||
             kind==COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED))failSoon();
         return S_OK;
       }).Get(),&t);
     if(FAILED(view->Navigate(invite.c_str())))failSoon();
     return S_OK;
   });
  auto env=Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
   [done](HRESULT hr,ICoreWebView2Environment* e)->HRESULT{
     if(!closing&&(FAILED(hr)||!e||FAILED(e->CreateCoreWebView2Controller(win,done.Get()))))failSoon();
     return S_OK;
   });
  return CreateCoreWebView2EnvironmentWithOptions(nullptr,cache.c_str(),nullptr,env.Get());
}

// Exercise the real rendering process and the workbench's API before success.
// The probe cannot change settings or edit notes, even on an existing library.
static void inspectPage(){
  if(!probe||closing||!view||probing)return;
  probing=true;
  const auto expr=LR"JS((()=>{
    if(document.title!=='工作台 · GlowOS'||!document.querySelector('#main[data-route=home] footer'))return false;
    const nav=document.querySelector('#top [data-go=library]');
    if(!nav)return false;
    nav.click();
    return document.title==='项目 · GlowOS'&&!!document.querySelector('#main[data-route=library] footer');
  })())JS";
  auto done=Callback<ICoreWebView2ExecuteScriptCompletedHandler>([](HRESULT h,LPCWSTR value)->HRESULT{
    probing=false;
    if(!closing&&SUCCEEDED(h)&&value&&wcscmp(value,L"true")==0){
      verified=true;KillTimer(win,review);PostMessageW(win,WM_CLOSE,0,0);
    }
    return S_OK;
  });
  if(FAILED(view->ExecuteScript(expr,done.Get())))failSoon();
}
static void readReady(){
  DWORD available=0;
  if(!PeekNamedPipe(outReader.h,nullptr,0,nullptr,&available,nullptr)||!available){
    DWORD code=1;
    if(GetExitCodeProcess(server.h,&code)&&code!=STILL_ACTIVE){
      KillTimer(win,waitReady);
      if(!code)PostMessageW(win,WM_CLOSE,0,0);else failSoon();
    }
    return;
  }
  char buf[1024];DWORD got=0;
  if(!ReadFile(outReader.h,buf,std::min<DWORD>(available,sizeof(buf)),&got,nullptr)){
    failSoon();return;
  }
  pending.append(buf,got);
  if(pending.size()>32768){failSoon();return;}
  for(;;){
    auto end=pending.find('\n');if(end==std::string::npos)break;
    auto line=pending.substr(0,end);pending.erase(0,end+1);
    if(invitation(line)){
      KillTimer(win,waitReady);SetTimer(win,waitPage,20000,nullptr);
      if(FAILED(startView()))failSoon();
      return;
    }
  }
}
static LRESULT CALLBACK proc(HWND hwnd,UINT message,WPARAM wp,LPARAM lp){
  switch(message){
  case WM_GETMINMAXINFO:{
    auto m=reinterpret_cast<MINMAXINFO*>(lp);
    auto dpi=GetDpiForWindow(hwnd);
    m->ptMinTrackSize={MulDiv(385,dpi,96),MulDiv(410,dpi,96)};return 0;
  }
  case WM_PAINT:{
    PAINTSTRUCT ps{};HDC dc=BeginPaint(hwnd,&ps);
    RECT r{};GetClientRect(hwnd,&r);
    FillRect(dc,&r,brush);
    if(!loaded){
      SetBkMode(dc,TRANSPARENT);SetTextColor(dc,RGB(239,207,139));
      auto font=CreateFontW(-MulDiv(34,GetDpiForWindow(hwnd),96),0,0,0,FW_MEDIUM,FALSE,FALSE,FALSE,
        DEFAULT_CHARSET,OUT_DEFAULT_PRECIS,CLIP_DEFAULT_PRECIS,CLEARTYPE_QUALITY,DEFAULT_PITCH,L"Georgia");
      auto prev=SelectObject(dc,font);
      DrawTextW(dc,L"GlowOS",-1,&r,DT_SINGLELINE|DT_CENTER|DT_VCENTER);
      SelectObject(dc,prev);DeleteObject(font);
    }
    EndPaint(hwnd,&ps);return 0;
  }
  case WM_DPICHANGED:{
    auto r=reinterpret_cast<RECT*>(lp);
    SetWindowPos(hwnd,nullptr,r->left,r->top,r->right-r->left,r->bottom-r->top,SWP_NOZORDER|SWP_NOACTIVATE);
    resize();return 0;
  }
  case WM_SIZE:if(ctl){ctl->put_IsVisible(wp!=SIZE_MINIMIZED);if(wp!=SIZE_MINIMIZED)resize();}return 0;
  case WM_MOVE:if(ctl)ctl->NotifyParentWindowPositionChanged();break;
  case WM_SETFOCUS:if(ctl)ctl->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);return 0;
  case WM_TIMER:if(wp==waitReady)readReady();else if(wp==waitPage)failSoon();else if(wp==review)inspectPage();return 0;
  case WM_CLOSE:DestroyWindow(hwnd);return 0;
  case problem:
    KillTimer(hwnd,waitReady);KillTimer(hwnd,waitPage);
    if(!probe)MessageBoxW(hwnd,L"工作台未能载入。资料库保留在原处。\n请用同目录的“打开 GlowOS.vbs”打开浏览器版。",L"GlowOS",MB_OK|MB_ICONWARNING);
    DestroyWindow(hwnd);return 0;
  case WM_DESTROY:
    closing=true;
    if(ctl)ctl->Close();
    view.Reset();ctl.Reset();inWriter.reset();outReader.reset();
    PostQuitMessage(hasError?1:0);return 0;
  }
  return DefWindowProcW(hwnd,message,wp,lp);
}

int WINAPI wWinMain(HINSTANCE inst,HINSTANCE,PWSTR args,int){
  const bool check=wstring(args)==L"--check";
  probe=wstring(args)==L"--check-window";
  std::vector<wchar_t> bin(32768);
  auto n=GetModuleFileNameW(nullptr,bin.data(),static_cast<DWORD>(bin.size()));
  if(!n||n>=bin.size())return 1;
  wstring root(bin.data(),n);root.resize(root.find_last_of(L"\\/"));
  const auto node=nodePath();
  if(check){
    if(!launch(root,node,true)||WaitForSingleObject(server.h,18000)!=WAIT_OBJECT_0)return 1;
    DWORD code=1;return GetExitCodeProcess(server.h,&code)&&!code?0:1;
  }
  if(probe&&!isFile(root+L"\\data\\glow.json"))return 2;
  SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
  const auto id=installId(root),title=L"GlowOS.Window."+id;
  Handle instance;
  instance.h=CreateMutexW(nullptr,FALSE,(L"Local\\"+title).c_str());
  if(instance.h&&GetLastError()==ERROR_ALREADY_EXISTS){
    if(probe)return 3;
    for(int i=0;i<40;++i){
      if(auto prior=FindWindowW(title.c_str(),nullptr)){
        if(IsIconic(prior))ShowWindow(prior,SW_RESTORE);
        SetForegroundWindow(prior);return 0;
      }
      Sleep(35);
    }
  }
  if(node.empty()||!isFile(root+L"\\launch.mjs"))
    return warn(L"请确认已解压完整目录，并可通过 PATH 启动 Node.js 24 或更新版。");
  if(FAILED(CoInitializeEx(nullptr,COINIT_APARTMENTTHREADED)))return 1;
  // Keep the browser profile separate from program versions and user backups.
  cache=root+L"\\window-cache";
  if(!CreateDirectoryW(cache.c_str(),nullptr)&&GetLastError()!=ERROR_ALREADY_EXISTS)
    return warn(L"无法创建窗口缓存。请将软件解压到可写入的位置。");
  auto a=GetFileAttributesW(cache.c_str());
  if(a==INVALID_FILE_ATTRIBUTES||!(a&FILE_ATTRIBUTE_DIRECTORY)||(a&FILE_ATTRIBUTE_REPARSE_POINT))
    return warn(L"窗口缓存必须是程序目录下的普通文件夹。");
  brush=CreateSolidBrush(green);
  WNDCLASSW klass{};
  klass.hInstance=inst;klass.lpfnWndProc=proc;klass.lpszClassName=title.c_str();klass.hbrBackground=brush;
  klass.hCursor=LoadCursorW(nullptr,IDC_ARROW);klass.hIcon=LoadIconW(inst,MAKEINTRESOURCEW(1));
  if(!RegisterClassW(&klass))return 1;
  RECT rect{};SystemParametersInfoW(SPI_GETWORKAREA,0,&rect,0);
  const auto dx=rect.right-rect.left,dy=rect.bottom-rect.top;
  const int dpi=GetDpiForSystem();
  const int width=std::min<int>(MulDiv(1480,dpi,96),dx*94/100),height=std::min<int>(MulDiv(960,dpi,96),dy*93/100);
  win=CreateWindowExW(0,title.c_str(),L"GlowOS",WS_OVERLAPPEDWINDOW|WS_CLIPCHILDREN,
    rect.left+(dx-width)/2,rect.top+(dy-height)/2,width,height,nullptr,nullptr,inst,nullptr);
  if(!win)return 1;
  colorFrame(true);
  if(!probe){ShowWindow(win,SW_SHOWNORMAL);UpdateWindow(win);}else SetTimer(win,waitPage,20000,nullptr);
  if(!launch(root,node,false))failSoon();else SetTimer(win,waitReady,45,nullptr);
  MSG msg{};
  while(GetMessageW(&msg,nullptr,0,0)>0){TranslateMessage(&msg);DispatchMessageW(&msg);}
  if(server.h)WaitForSingleObject(server.h,1600);
  win=nullptr;
  CoUninitialize();DeleteObject(brush);
  return probe&&!verified ? 4 : static_cast<int>(msg.wParam);
}
