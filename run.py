import os
import secrets
import socket
import uvicorn

def local_ips():
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("192.0.2.1", 80))
        ips.add(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith("127."):
                ips.add(ip)
    except Exception:
        pass
    return sorted(ips)

def main():
    pin = os.environ.get("SHARELAN_PIN") or f"{secrets.randbelow(900000) + 100000}"
    os.environ["SHARELAN_PIN"] = pin
    port = int(os.environ.get("SHARELAN_PORT", "8765"))
    ips = local_ips()
    print("\n" + "=" * 58)
    print("                 SHARE Lan is starting")
    print("=" * 58)
    print(f"Access PIN: {pin}")
    print(f"On this computer: http://127.0.0.1:{port}/")
    for ip in ips:
        print(f"On your network:  http://{ip}:{port}/")
    print("\nOpen a network address on another device connected to the same Wi-Fi.")
    print("Keep this terminal open while sharing.")
    print("Press CTRL+C to stop the server.")
    print("=" * 58 + "\n")
    uvicorn.run("sharelan.main:app", host="0.0.0.0", port=port, reload=False)

if __name__ == "__main__":
    main()
