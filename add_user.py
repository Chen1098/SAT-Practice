"""给网站 sat.chenxu.org 添加用户，或重设已有用户的密码。

    python add_user.py Alvin                     # 交互输入密码
    echo 密码 | python add_user.py Alvin --stdin   # 从标准输入读密码
    python add_user.py Alvin --local             # 写到本地测试库（npx wrangler dev 用）
    python add_user.py Chen --admin              # 管理员：网站上多一个 Students 页，能看所有人的记录

密码在本地算成 PBKDF2-SHA256 哈希（和 worker/index.js 同样的参数）再写进 D1，数据库里不存明文。
用户名登录时不区分大小写；做题记录跟着用户名走，重设密码不影响记录。
"""
import getpass
import hashlib
import os
import re
import subprocess
import sys
import time

ITER = 100000  # 必须和 worker/index.js 的 PBKDF2_ITER 一致


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(args) != 1 or not re.fullmatch(r"[A-Za-z0-9_.-]{1,32}", args[0]):
        sys.exit("用法：python add_user.py <用户名>   （用户名只能是字母、数字、_ . -，最多 32 个字符）")
    display = args[0]
    if "--stdin" in sys.argv:
        password = sys.stdin.readline().rstrip("\r\n")
    else:
        password = getpass.getpass(f"{display} 的密码：")
        if password != getpass.getpass("再输入一次："):
            sys.exit("两次输入的密码不一样")
    if not password:
        sys.exit("密码不能为空")

    admin = 1 if "--admin" in sys.argv else 0
    salt = os.urandom(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, ITER).hex()
    # 用户名已校验只含安全字符，salt/hash 是 hex，可以直接拼进 SQL
    # 不带 --admin 重设密码时保留原来的管理员身份
    sql = (f"INSERT INTO users (username, display, salt, hash, created, is_admin) "
           f"VALUES ('{display.lower()}', '{display}', '{salt.hex()}', '{digest}', {int(time.time())}, {admin}) "
           f"ON CONFLICT(username) DO UPDATE SET display = excluded.display, salt = excluded.salt, hash = excluded.hash"
           f"{', is_admin = 1' if admin else ''}; "
           f"DELETE FROM sessions WHERE username = '{display.lower()}';")
    root = os.path.dirname(os.path.abspath(__file__))
    r = subprocess.run(["npx", "-y", "wrangler@4", "d1", "execute", "sat-practice", "--local" if "--local" in sys.argv else "--remote", "--command", sql],
                       cwd=root, shell=(os.name == "nt"), capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode:
        sys.exit("写入失败：\n" + r.stdout[-2000:] + r.stderr[-2000:])
    print(f"已设置用户 {display}{'（管理员）' if admin else ''}（已登录的设备需要重新登录）")


if __name__ == "__main__":
    main()
