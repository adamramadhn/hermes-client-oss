#!/usr/bin/env python3
"""Fuzz regresi kebocoran untuk scripts/nginx-pwa.py (dipanggil dari nginx-pwa.test.ts).

Argumen: <path nginx-pwa.py> <seed> <N>. Setiap iterasi merakit keluaran `nginx -T` berisi token
acak (huruf saja, hex kecil, alnum, base64url) di posisi include, listen, path ber-*, server_name,
nama direktif, $var, Lua, string, operand if, return, alias, host proxy_pass, upstream, header,
set, error_page, location, path proxy_pass, client_max_body_size; versi sah dan versi rusak (GALAT).
Keluaran periksa/cetak/rencana-3b (tanpa baris internal BERKAS=) tidak boleh memuat token mana pun.
Mencetak JSON {jumlah, galat, bocor[:20], nbocor}.
"""
import contextlib, importlib.util, io, json, random, sys

sys.dont_write_bytecode = True  # jangan tinggalkan __pycache__ di scripts/ (tree build harus bersih)
spec = importlib.util.spec_from_file_location("np", sys.argv[1])
np = importlib.util.module_from_spec(spec); spec.loader.exec_module(np)
ALFABET = {
    "huruf": "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "hex": "0123456789abcdef",
    "alnum": "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
    "b64url": "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_",
}
rng = random.Random(int(sys.argv[2]))
N = int(sys.argv[3])
bocor, jumlah, galat = [], 0, {"valid": 0, "rusak": 0}

def tok(alf):
    t = "".join(rng.choice(ALFABET[alf]) for _ in range(rng.randint(10, 32)))
    return t

def jalankan(teks, toks, label):
    global jumlah
    for cmd in ("periksa", "cetak", "rencana"):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            try:
                k = np.Konfig(teks)
                if cmd == "periksa": np.cmd_periksa(k, "pwa.contoh.id")
                elif cmd == "cetak": np.cmd_cetak(k)
                else: np.cmd_rencana(k)
            except np.Galat as e:
                galat[label.split(":")[-1]] += 1
                print(f"GALAT: {e}")
        o = out.getvalue()
        if cmd == "rencana":  # BERKAS= sengaja path asli (internal, tidak dicetak ke operator)
            o = "\n".join(l for l in o.split("\n") if not l.startswith("BERKAS="))
        jumlah += 1
        for posisi, t in toks.items():
            if t in o:
                bocor.append({"label": label, "cmd": cmd, "posisi": posisi, "token": t})

for i in range(N):
    alf = list(ALFABET)[i % 4]
    t = {p: tok(alf) for p in ("include", "inc_isi", "listen", "listen2", "path_bintang", "server_name", "sn2",
                               "direktif", "var", "var2", "lua", "string", "string2", "if_lit", "return", "alias",
                               "proxy_host", "upstream", "header", "set", "error_page", "lokasi", "proxy_path", "cmbs")}
    srv = f"""server {{
    listen 443 ssl;
    listen 127.0.0.1:{t['listen']} ssl;
    listen {t['listen2']};
    server_name pwa.contoh.id {t['server_name']} {t['sn2']}.contoh.id;
    client_max_body_size 32m;
    include /etc/nginx/snippets/{t['include']}.conf;
    {t['direktif']} on;
    set ${t['var']} "{t['set']}";
    if ($http_{t['if_lit']} = "{t['if_lit']}x") {{ return 403; }}
    location /api/{t['path_bintang']}/* {{ alias /srv/{t['alias']}/; }}
    location = /{t['lokasi']} {{ return 302 https://{t['return']}.contoh.id/; }}
    error_page 404 /{t['error_page']}.html;
    location / {{
        proxy_set_header X-{t['header']} ${t['var2']};
        proxy_set_header Host $host;
        content_by_lua_block {{ ngx.say("{t['lua']}"); }}
        add_header X-Str "{t['string']} {t['string2']}";
        proxy_pass http://127.0.0.1:3900;
    }}
    location /up {{ proxy_pass http://{t['upstream']}; }}
    location /ph {{ proxy_pass http://{t['proxy_host']}:3900; }}
    location /pp {{ client_max_body_size 30m; proxy_pass http://127.0.0.1:3900/{t['proxy_path']}; }}
}}
"""
    teks = (
        "# configuration file /etc/nginx/nginx.conf:\nhttp {\n    include /etc/nginx/conf.d/*.conf;\n    include /etc/nginx/sites-enabled/*;\n}\n"
        f"# configuration file /etc/nginx/conf.d/up.conf:\nupstream {t['upstream']} {{ server 127.0.0.1:3900; }}\n"
        f"# configuration file /etc/nginx/snippets/{t['include']}.conf:\nproxy_set_header X-Inc {t['inc_isi']};\n"
        f"# configuration file /etc/nginx/sites-enabled/pwa:\n{srv}"
    )
    jalankan(teks, t, f"{i}:{alf}:valid")
    # Varian rusak: Lua tanpa ';', string sebagai direktif, nilai client_max_body_size acak → GALAT.
    rusak = (
        teks.replace(f'ngx.say("{t["lua"]}");', f'ngx.say("{t["lua"]}")')
        .replace("    client_max_body_size 32m;\n", f'    location /x {{ "{t["string"]}" }}\n', 1)
        .replace("client_max_body_size 30m;", f"client_max_body_size {t['cmbs']};")
    )
    jalankan(rusak, t, f"{i}:{alf}:rusak")

print(json.dumps({"jumlah": jumlah, "galat": galat, "bocor": bocor[:20], "nbocor": len(bocor)}))
