import http.server
import socketserver
import webbrowser
import threading
import functools
import os
import sys

BASE = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(BASE, "dist")
os.chdir(DIST)

Handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=DIST)


class Server(socketserver.TCPServer):
    allow_reuse_address = True


def main():
    port = int(os.environ.get("PORT", "8123"))
    httpd = None
    for p in range(port, port + 20):
        try:
            httpd = Server(("127.0.0.1", p), Handler)
            port = p
            break
        except OSError:
            continue
    if httpd is None:
        print("找不到可用端口，请关闭占用 8123-8142 的程序后重试。")
        sys.exit(1)

    url = f"http://127.0.0.1:{port}/"
    print("=" * 46)
    print("  销钉工坊 Dowel Studio")
    print("  " + url)
    print("  关闭此窗口即停止服务")
    print("=" * 46)
    # v2.27：自动化（便携包校验 / 无头测试）不需要弹窗，设 DOWEL_NO_OPEN=1 就不开浏览器
    if os.environ.get("DOWEL_NO_OPEN") != "1":
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
