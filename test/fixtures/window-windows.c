// The same test as window-linux.c for Windows, through WGL.
#include <windows.h>
#include <GL/gl.h>
#include <stdio.h>
#include <stdlib.h>
int main(int argc, char **argv) {
  int seconds = argc > 1 ? atoi(argv[1]) : 15;
  FILE *report = fopen("report.txt", "w");
  if (!report) return 2;
  SYSTEM_INFO s; GetNativeSystemInfo(&s);
  fprintf(report, "started nativearch=%u appid=%s\n", s.wProcessorArchitecture, getenv("SteamAppId") ? getenv("SteamAppId") : "-"); fflush(report);
  WNDCLASSA k = {.lpfnWndProc = DefWindowProcA, .hInstance = GetModuleHandleA(NULL), .lpszClassName = "itchframe", .style = CS_OWNDC};
  RegisterClassA(&k);
  HWND w = CreateWindowA("itchframe", "itch-frame Windows test", WS_OVERLAPPEDWINDOW | WS_VISIBLE, 0, 0, 1280, 720, NULL, NULL, k.hInstance, NULL);
  HDC dc = GetDC(w);
  PIXELFORMATDESCRIPTOR p = {sizeof p, 1, PFD_DRAW_TO_WINDOW | PFD_SUPPORT_OPENGL | PFD_DOUBLEBUFFER, PFD_TYPE_RGBA, 32};
  SetPixelFormat(dc, ChoosePixelFormat(dc, &p), &p);
  HGLRC c = wglCreateContext(dc);
  if (!c || !wglMakeCurrent(dc, c)) { fprintf(report, "no GL context\n"); return 5; }
  fprintf(report, "renderer=%s\nversion=%s\n", glGetString(GL_RENDERER), glGetString(GL_VERSION)); fflush(report);
  DWORD end = GetTickCount() + seconds * 1000; long frames = 0; MSG m;
  while (GetTickCount() < end) {
    while (PeekMessageA(&m, NULL, 0, 0, PM_REMOVE)) DispatchMessageA(&m);
    glClearColor(.35f, .2f, .5f, 1); glClear(GL_COLOR_BUFFER_BIT); glRotatef(1, 0, 0, 1);
    glBegin(GL_TRIANGLES); glColor3f(1, .4f, .4f); glVertex2f(-.6f, -.5f); glColor3f(1, 1, .5f); glVertex2f(.6f, -.5f); glColor3f(1, 1, 1); glVertex2f(0, .6f); glEnd();
    SwapBuffers(dc); frames++;
  }
  fprintf(report, "done frames=%ld\n", frames); fclose(report);
  return 0;
}
