#!/usr/bin/env python3
"""Pemeriksa konfigurasi nginx untuk PWA hermes-client (lihat docs/auth-rute.md, bagian jaringan dan proxy).

Membaca keluaran `nginx -T` dari stdin (semua berkas konfigurasi aktif, masing-masing diawali
`# configuration file <path>:`), mem-parse sintaks nginx (kutip, komentar, `${var}`), me-resolve
`include` (glob, relatif ke direktori nginx.conf), lalu menilai setiap blok `server` yang
mem-proxy ke PWA (127.0.0.1/localhost/[::1]:3900, langsung atau lewat `upstream`).

Semantik pewarisan nginx yang dipakai:
- `client_max_body_size`: nilai terdekat (location → server → http), bawaan 1m.
- `proxy_set_header`: level yang punya SATU saja `proxy_set_header` tidak mewarisi dari atas;
  level tanpa `proxy_set_header` mewarisi seluruh daftar level di atasnya.
- `proxy_pass_request_headers`: nilai terdekat, bawaan on.

Perintah:
  periksa [--host H]  exit 0 bila setiap titik proxy ke PWA: header Cf-Access-Jwt-Assertion tidak
                      ditimpa/dikosongkan, penerusan header tidak dimatikan, dan
                      client_max_body_size efektif 26m–32m (dan H ada di server_name PWA).
  cetak               cetak STRUKTUR blok server PWA (include di-resolve); hanya nilai dari kamus
                      tertutup yang tampil, token lain → <disamarkan>/<path>/<header>/<direktif>/
                      $<var>; nama berkas → <berkas#n> (nomor urut stabil di nginx -T).
  rencana-3b          bila aman disisip otomatis: BERKAS=, BARIS= (path ASLI, baris pembuka `{`
                      blok server PWA; hanya untuk penyisip otomatis client_max_body_size, tidak dicetak) dan TAMPIL=
                      (<berkas#n>:baris); SUDAH bila tak perlu; exit 3 (dengan alasan) bila tidak aman.
Galat parse / bentuk tak terduga → exit 2 (gagal-tertutup); pesan hanya <berkas#n>:baris.
Semua keluaran dibaca model pihak ketiga: tidak ada nilai konfigurasi di luar kamus tertutup.
"""
import fnmatch
import os
import re
import sys

MIN_BODY = 26 * 1024 * 1024
MAX_BODY = 32 * 1024 * 1024
RE_PWA = re.compile(r"^(?:https?://)?(?:127\.0\.0\.1|localhost|\[::1\]):3900(?:/.*)?$")
RE_HEADER = re.compile(r"^(?:https?://)?([^/:]+|\[[^\]]+\])(?::(\d+))?(?:/.*)?$")
JWT_HEADER = "cf-access-jwt-assertion"


class Galat(Exception):
    pass


# Nomor urut berkas di `nginx -T` (stabil): keluaran hanya memuat `<berkas#n>`, tidak pernah path.
NOMOR_BERKAS = {}


def berkas_aman(p):
    return f"<berkas#{NOMOR_BERKAS.get(p, '?')}>"


class Direktif:
    __slots__ = ("nama", "arg", "berkas", "baris", "blok", "baris_buka")

    def __init__(self, nama, arg, berkas, baris, blok=None, baris_buka=None):
        self.nama, self.arg, self.berkas, self.baris = nama, arg, berkas, baris
        self.blok, self.baris_buka = blok, baris_buka


def pisah_berkas(teks):
    """`nginx -T` → [(path, isi)] berurutan; berkas pertama = nginx.conf."""
    hasil, cur, buf = [], None, []
    for baris in teks.split("\n"):
        m = re.match(r"^# configuration file (.+):$", baris)
        if m:
            if cur is not None:
                hasil.append((cur, "\n".join(buf)))
            cur, buf = m.group(1), []
        elif cur is not None:
            buf.append(baris)
    if cur is not None:
        hasil.append((cur, "\n".join(buf)))
    if not hasil:
        raise Galat("masukan bukan keluaran nginx -T (tanpa '# configuration file')")
    return hasil


def token(isi, berkas):
    """Tokenizer sintaks nginx: (jenis, nilai, baris); jenis kata/{/}/;."""
    out, i, n, baris = [], 0, len(isi), 1
    while i < n:
        c = isi[i]
        if c == "\n":
            baris += 1
            i += 1
        elif c in " \t\r":
            i += 1
        elif c == "#":
            while i < n and isi[i] != "\n":
                i += 1
        elif c in "{};":
            out.append((c, c, baris))
            i += 1
        elif c in "\"'":
            q, j, buf, awal = c, i + 1, [], baris
            while j < n and isi[j] != q:
                if isi[j] == "\\" and j + 1 < n:
                    buf.append(isi[j + 1])
                    j += 2
                    continue
                if isi[j] == "\n":
                    baris += 1
                buf.append(isi[j])
                j += 1
            if j >= n:
                raise Galat(f"{berkas_aman(berkas)}:{awal}: kutip tidak ditutup")
            out.append(("kata", "".join(buf), awal))
            i = j + 1
        else:
            j, buf = i, []
            while j < n and isi[j] not in " \t\r\n;{}":
                if isi[j] == "$" and j + 1 < n and isi[j + 1] == "{":
                    k = isi.find("}", j)
                    if k < 0:
                        raise Galat(f"{berkas_aman(berkas)}:{baris}: sintaks tak terduga")
                    buf.append(isi[j : k + 1])
                    j = k + 1
                    continue
                if isi[j] == "\\" and j + 1 < n:
                    buf.append(isi[j : j + 2])
                    j += 2
                    continue
                buf.append(isi[j])
                j += 1
            out.append(("kata", "".join(buf), baris))
            i = j
    return out


def parse(tok, berkas):
    pos = 0

    def blok(tingkat):
        nonlocal pos
        hasil = []
        while pos < len(tok):
            jenis, nilai, baris = tok[pos]
            if jenis == "}":
                if tingkat == 0:
                    raise Galat(f"{berkas_aman(berkas)}:{baris}: sintaks tak terduga")
                pos += 1
                return hasil
            if jenis != "kata":
                raise Galat(f"{berkas_aman(berkas)}:{baris}: sintaks tak terduga")
            nama, arg, pos = nilai, [], pos + 1
            while pos < len(tok) and tok[pos][0] == "kata":
                arg.append(tok[pos][1])
                pos += 1
            if pos >= len(tok):
                raise Galat(f"{berkas_aman(berkas)}:{baris}: sintaks tak terduga")
            jenis2, _, baris2 = tok[pos]
            pos += 1
            if jenis2 == ";":
                hasil.append(Direktif(nama, arg, berkas, baris))
            elif jenis2 == "{":
                anak = blok(tingkat + 1)
                hasil.append(Direktif(nama, arg, berkas, baris, anak, baris2))
            else:
                raise Galat(f"{berkas_aman(berkas)}:{baris2}: sintaks tak terduga")
        if tingkat != 0:
            raise Galat(f"{berkas_aman(berkas)}: blok tidak ditutup")
        return hasil

    return blok(0)


class Konfig:
    def __init__(self, teks):
        self.berkas = pisah_berkas(teks)
        NOMOR_BERKAS.clear()
        NOMOR_BERKAS.update({path: i + 1 for i, (path, _) in enumerate(self.berkas)})
        self.isi = dict(self.berkas)
        self.utama = self.berkas[0][0]
        self.prefix = os.path.dirname(self.utama)
        self._parsed = {}
        self.akar = self.resolve(self.parsed(self.utama), 0)

    def parsed(self, path):
        if path not in self._parsed:
            self._parsed[path] = parse(token(self.isi[path], path), path)
        return self._parsed[path]

    def resolve(self, daftar, kedalaman):
        if kedalaman > 20:
            raise Galat("include terlalu dalam")
        hasil = []
        for d in daftar:
            if d.nama == "include" and d.blok is None:
                if len(d.arg) != 1:
                    raise Galat(f"{berkas_aman(d.berkas)}:{d.baris}: include tak lazim")
                pola = d.arg[0] if os.path.isabs(d.arg[0]) else os.path.join(self.prefix, d.arg[0])
                cocok = sorted(p for p in self.isi if fnmatch.fnmatchcase(p, pola))
                if not cocok and not any(ch in pola for ch in "*?["):
                    raise Galat(f"{berkas_aman(d.berkas)}:{d.baris}: berkas include tidak ada di nginx -T")
                for p in cocok:
                    hasil.extend(self.resolve(self.parsed(p), kedalaman + 1))
            elif d.blok is not None:
                hasil.append(Direktif(d.nama, d.arg, d.berkas, d.baris, self.resolve(d.blok, kedalaman), d.baris_buka))
            else:
                hasil.append(d)
        return hasil


def ukuran(v):
    m = re.match(r"^(\d+)([kKmMgG]?)$", v)
    if not m:
        raise Galat("nilai client_max_body_size tak dikenal")
    kali = {"": 1, "k": 1024, "m": 1024**2, "g": 1024**3}[m.group(2).lower()]
    return int(m.group(1)) * kali


def target_pwa(arg, upstream):
    if not arg:
        return False
    t = arg[0]
    if RE_PWA.match(t):
        return True
    m = RE_HEADER.match(t)
    if m and m.group(1) in upstream:
        return upstream[m.group(1)]
    return False


def kumpulkan_upstream(http):
    hasil = {}
    for d in http:
        if d.nama == "upstream" and d.blok is not None and d.arg:
            hasil[d.arg[0]] = any(
                s.nama == "server" and s.arg and re.match(r"^(?:127\.0\.0\.1|localhost|\[::1\]):3900$", s.arg[0])
                for s in d.blok
            )
    return hasil


class Konteks:
    def __init__(self, cmbs=None, cmbs_dari=None, psh=None, prh="on"):
        self.cmbs, self.cmbs_dari = cmbs, cmbs_dari
        self.psh = psh or []
        self.prh = prh

    def turun(self, daftar, level):
        """`level` = Direktif blok (location/if/…) atau string "http"/"server"."""
        k = Konteks(self.cmbs, self.cmbs_dari, self.psh, self.prh)
        sendiri = [d for d in daftar if d.nama == "proxy_set_header"]
        if sendiri:
            k.psh = [(d, level) for d in sendiri]
        for d in daftar:
            if d.nama == "client_max_body_size" and d.arg:
                k.cmbs, k.cmbs_dari = d.arg[0], (level, d)
            elif d.nama == "proxy_pass_request_headers" and d.arg:
                k.prh = d.arg[0].lower()
        return k


def titik_proxy(daftar, konteks, upstream, jalur, keluar):
    """Telusuri location/if; catat setiap proxy_pass ke PWA beserta konteks efektifnya."""
    for d in daftar:
        if d.nama == "proxy_pass" and target_pwa(d.arg, upstream):
            keluar.append((jalur, konteks, d))
    for d in daftar:
        if d.blok is not None and d.nama in ("location", "if", "limit_except"):
            titik_proxy(d.blok, konteks.turun(d.blok, d), upstream, jalur + [d], keluar)


def bersihkan_header(daftar):
    """Direktif yang menghapus header JWT di modul headers-more."""
    return [d for d in daftar if d.nama.startswith("more_") and any(JWT_HEADER in a.lower() for a in d.arg)]


def server_pwa(konfig):
    hasil = []
    for http in (d for d in konfig.akar if d.nama == "http" and d.blok is not None):
        upstream = kumpulkan_upstream(http.blok)
        k_http = Konteks().turun(http.blok, "http")
        for s in (d for d in http.blok if d.nama == "server" and d.blok is not None):
            k_srv = k_http.turun(s.blok, "server")
            titik = []
            titik_proxy(s.blok, k_srv, upstream, [], titik)
            if titik:
                hasil.append((s, http, titik))
    return hasil


def nama_server(s):
    return [a for d in s.blok if d.nama == "server_name" for a in d.arg]


def semua_direktif(daftar):
    for d in daftar:
        yield d
        if d.blok is not None:
            yield from semua_direktif(d.blok)


def nilai_titik(konteks):
    v = konteks.cmbs or "1m"
    return v, ukuran(v)


# ── Penyaji keluaran: KAMUS TERTUTUP (review #18 r4) ────────────────────────
# Keluaran (periksa, cetak, rencana-3b, GALAT) dibaca model pihak ketiga. Yang dicetak hanya
# struktur + nilai dari kamus di bawah; setiap token lain → penanda generik, tanpa heuristik.
SAMAR = "<disamarkan>"
DIREKTIF = frozenset("""
http server location listen server_name include root alias index try_files return rewrite if set
error_page internal limit_except upstream keepalive map default types default_type charset
client_max_body_size client_body_buffer_size client_body_timeout client_header_timeout
client_header_buffer_size large_client_header_buffers keepalive_timeout send_timeout sendfile
tcp_nopush tcp_nodelay server_tokens absolute_redirect port_in_redirect underscores_in_headers
ignore_invalid_headers chunked_transfer_encoding http2 resolver resolver_timeout
proxy_pass proxy_set_header proxy_http_version proxy_buffering proxy_request_buffering
proxy_read_timeout proxy_send_timeout proxy_connect_timeout proxy_redirect proxy_cache
proxy_cache_bypass proxy_no_cache proxy_hide_header proxy_pass_header proxy_pass_request_headers
proxy_pass_request_body proxy_buffer_size proxy_buffers proxy_busy_buffers_size
proxy_max_temp_file_size proxy_intercept_errors proxy_ssl_server_name proxy_ssl_verify
proxy_ignore_headers proxy_next_upstream add_header expires etag gzip gzip_types gzip_vary
gzip_proxied gzip_min_length gzip_comp_level ssl_certificate ssl_certificate_key ssl_protocols
ssl_ciphers ssl_prefer_server_ciphers ssl_session_cache ssl_session_timeout ssl_session_tickets
ssl_stapling ssl_stapling_verify ssl_trusted_certificate ssl_dhparam ssl_password_file ssl_ecdh_curve
access_log error_log log_format log_not_found auth_request auth_request_set auth_basic
auth_basic_user_file allow deny limit_req limit_req_zone limit_conn limit_conn_zone
real_ip_header set_real_ip_from real_ip_recursive secure_link secure_link_md5 secure_link_secret
more_set_headers more_clear_headers more_set_input_headers more_clear_input_headers
content_by_lua_block access_by_lua_block rewrite_by_lua_block header_filter_by_lua_block
content_by_lua_file access_by_lua_file
user worker_processes pid events worker_connections multi_accept load_module stream
""".split())
OPERATOR = frozenset("= != ~ ~* !~ !~* ^~ -f !-f -d !-d -e !-e -x !-x".split())
VARIABEL = frozenset("""
host http_host remote_addr binary_remote_addr remote_port proxy_add_x_forwarded_for scheme
request_uri uri document_uri args query_string is_args request_method server_name server_port
server_addr https proxy_host proxy_port http_upgrade http_connection http_x_forwarded_for
http_x_forwarded_proto http_x_forwarded_host http_x_real_ip http_cf_access_jwt_assertion
http_cf_connecting_ip request_id status document_root realpath_root content_type content_length
request_length request_time upstream_addr upstream_status
""".split())
HEADER = {h.lower(): h for h in """
Cf-Access-Jwt-Assertion Host X-Forwarded-For X-Forwarded-Proto X-Forwarded-Host X-Forwarded-Port
X-Forwarded-Prefix X-Forwarded-Server X-Forwarded-Ssl X-Real-IP Upgrade Connection
""".split()}
PATH_DIKENAL = frozenset("""
/ /api /api/ /api/gw /api/gw/ /api/gw/stream /api/gw/stream/ /api/gw/health /api/ledger /api/ledger/
/api/widget /api/widget/ /ledger /ledger/ /_next /_next/ /_next/static /_next/static/ /_cf_verify
/maintenance /sw.js /manifest.webmanifest
""".split())
LISTEN_KATA = frozenset("ssl http2 default_server reuseport ipv6only=on ipv6only=off".split())
RE_UKURAN = re.compile(r"^\d{1,4}[kKmMgG]?$")
RE_KODE = re.compile(r"^[1-5]\d\d$")
RE_LISTEN_ALAMAT = re.compile(r"^(?:(127\.0\.0\.1|0\.0\.0\.0|\[::\]|\[::1\]):)?(\d{1,5})$")
RE_PROXY_LOOPBACK = re.compile(r"^http://(127\.0\.0\.1|localhost|\[::1\]):(\d{1,5})(/.*)?$")
RE_SATU_VAR = re.compile(r"\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?")


def nama_aman(n):
    return n if n in DIREKTIF else "<direktif>"


def port_sah(p):
    return p.isdigit() and 1 <= int(p) <= 65535


def variabel(a):
    """Token yang seluruhnya variabel → tiap variabel bawaan apa adanya, lainnya `$<var>`; None bila bukan."""
    bagian = RE_SATU_VAR.findall(a)
    if not bagian or RE_SATU_VAR.sub("", a) != "":
        return None
    return "".join(f"${v}" if v in VARIABEL else "$<var>" for v in bagian)


def path_aman(p):
    return p if p in PATH_DIKENAL else "<path>"


def arg_aman(nama, i, a):
    v = variabel(a)
    if nama == "set":
        return v if i == 0 and v else SAMAR
    if nama in ("proxy_set_header", "add_header", "proxy_hide_header", "proxy_pass_header"):
        if i == 0:
            return HEADER.get(a.lower(), "<header>")
        return v if v else SAMAR
    if nama in ("more_set_headers", "more_clear_headers", "more_set_input_headers", "more_clear_input_headers"):
        return HEADER.get(a.lower(), SAMAR)
    if v:
        return v
    if a in OPERATOR:
        return a
    if nama == "if":  # operand literal if selalu disamarkan, berapa pun bentuknya
        return SAMAR
    if a in ("on", "off"):
        return a
    if nama == "listen":
        if a in LISTEN_KATA:
            return a
        m = RE_LISTEN_ALAMAT.match(a)
        return a if m and port_sah(m.group(2)) else SAMAR
    if nama == "proxy_pass":
        m = RE_PROXY_LOOPBACK.match(a)
        if m and port_sah(m.group(2)):
            sisa = m.group(3)
            return f"http://{m.group(1)}:{m.group(2)}" + ("" if sisa is None else path_aman(sisa) if sisa != "/" else "/")
        return SAMAR
    if nama in ("return", "error_page") and RE_KODE.match(a):
        return a
    if nama == "location" and a.startswith("/"):
        return path_aman(a)
    if RE_UKURAN.match(a):
        return a
    return SAMAR


def samarkan(nama, arg):
    """Argumen → kosakata tertutup. `if`: kurung dipertahankan, inti lewat `arg_aman`."""
    hasil = []
    for i, a in enumerate(arg):
        if nama == "if":
            buka = "(" if a.startswith("(") else ""
            tutup = ")" if a.endswith(")") and len(a) > len(buka) else ""
            inti = a[len(buka) : len(a) - len(tutup)]
            hasil.append(f"{buka}{arg_aman('if', i, inti) if inti else ''}{tutup}")
        else:
            hasil.append(arg_aman(nama, i, a))
    return hasil


def label_level(level):
    if isinstance(level, str):
        return level
    return f"{nama_aman(level.nama)} {' '.join(samarkan(level.nama, level.arg))}".strip()


def tampil_ukuran(v):
    return v if RE_UKURAN.match(v) else SAMAR


def masalah_titik(konteks):
    m = []
    for d, level in konteks.psh:
        # Meneruskan nilai yang sama (`$http_cf_access_jwt_assertion`) boleh; selain itu menimpa/mengosongkan.
        if d.arg and d.arg[0].lower() == JWT_HEADER and d.arg[1:] != ["$http_cf_access_jwt_assertion"]:
            m.append(f"proxy_set_header Cf-Access-Jwt-Assertion di {label_level(level)} ({berkas_aman(d.berkas)}:{d.baris}) menimpa/mengosongkan header JWT")
    if konteks.prh == "off":
        m.append("proxy_pass_request_headers off")
    v, b = nilai_titik(konteks)
    if not (MIN_BODY <= b <= MAX_BODY):
        dari = konteks.cmbs_dari
        asal = f" dari {label_level(dari[0])} ({berkas_aman(dari[1].berkas)}:{dari[1].baris})" if dari else " (bawaan nginx)"
        m.append(f"client_max_body_size {tampil_ukuran(v)}{asal} di luar 26m–32m")
    return m


def label_server(i, s):
    return f"server #{i} ({berkas_aman(s.berkas)}:{s.baris})"


def cmd_periksa(konfig, host):
    srv = server_pwa(konfig)
    if not srv:
        print("GAGAL: tidak ada blok server yang mem-proxy ke PWA :3900")
        return 1
    gagal = False
    for i, (s, http, titik) in enumerate(srv, 1):
        label = label_server(i, s)
        hapus = bersihkan_header(list(semua_direktif([s])) + [d for d in http.blok if d.nama.startswith("more_")])
        for d in hapus:
            print(f"GAGAL: {label}: {nama_aman(d.nama)} ({berkas_aman(d.berkas)}:{d.baris}) menghapus header JWT")
            gagal = True
        for jalur, k, _ in titik:
            tempat = f"{label} {' > '.join(label_level(x) for x in jalur) or '(server)'}"
            m = masalah_titik(k)
            for x in m:
                print(f"GAGAL: {tempat}: {x}")
            if not m:
                print(f"OK: {tempat}: client_max_body_size {tampil_ukuran(nilai_titik(k)[0])}, header JWT diteruskan")
            gagal = gagal or bool(m)
    if host is not None:
        semua = {n.lower() for s, _, _ in srv for n in nama_server(s)}
        if host.lower() not in semua:
            print("GAGAL: host PWA_HOST tidak ada di server_name blok server PWA")
            gagal = True
        else:
            print("OK: host PWA_HOST ada di server_name blok server PWA")
    return 1 if gagal else 0


def cetak_blok(daftar, tingkat, keluar):
    for d in daftar:
        arg = " ".join(samarkan(d.nama, d.arg))
        sumber = f"  # {berkas_aman(d.berkas)}:{d.baris}"
        nama = nama_aman(d.nama)
        if d.blok is None:
            keluar.append(f"{'    ' * tingkat}{nama}{(' ' + arg) if arg else ''};{sumber}")
        else:
            keluar.append(f"{'    ' * tingkat}{nama}{(' ' + arg) if arg else ''} {{{sumber}")
            # Isi blok Lua bukan sintaks nginx: hanya jumlah barisnya.
            if d.nama.endswith("_by_lua_block"):
                keluar.append(f"{'    ' * (tingkat + 1)}# <isi Lua disamarkan>")
            else:
                cetak_blok(d.blok, tingkat + 1, keluar)
            keluar.append(f"{'    ' * tingkat}}}")


def cmd_cetak(konfig):
    srv = server_pwa(konfig)
    if not srv:
        print("tidak ada blok server yang mem-proxy ke PWA :3900")
        return 1
    for i, (s, http, _) in enumerate(srv, 1):
        warisan = [d for d in http.blok if d.blok is None and d.nama in ("client_max_body_size", "proxy_set_header", "proxy_pass_request_headers")]
        keluar = [f"# --- {label_server(i, s)} (include di-resolve; hanya kosakata tertutup, lainnya disamarkan) ---"]
        if warisan:
            keluar.append("# diwarisi dari http:")
            cetak_blok(warisan, 0, keluar)
        cetak_blok([s], 0, keluar)
        print("\n".join(keluar))
    return 0


def cmd_rencana(konfig):
    """Keluaran mesin: BERKAS=/BARIS= (path ASLI, hanya untuk penyisip otomatis, tidak dicetak ke operator)
    + TAMPIL= (label aman). Alasan TIDAK AMAN memakai kosakata tertutup."""
    srv = server_pwa(konfig)
    if len(srv) != 1:
        print(f"TIDAK AMAN: {len(srv)} blok server mem-proxy ke PWA (harus tepat 1); pakai TAHAP 3a")
        return 3
    s, http, titik = srv[0]
    masalah = [x for _, k, _ in titik for x in masalah_titik(k)]
    if not masalah:
        print("SUDAH")
        return 0
    if any("client_max_body_size" not in x for x in masalah):
        print("TIDAK AMAN: ada masalah selain client_max_body_size (header JWT); pakai TAHAP 3a")
        return 3
    if any(d.nama == "client_max_body_size" for d in s.blok):
        print("TIDAK AMAN: server PWA sudah punya client_max_body_size (nilai salah); ubah manual lewat TAHAP 3a")
        return 3
    for _, k, _ in titik:
        if k.cmbs_dari and k.cmbs_dari[0] not in ("http", "server"):
            print(f"TIDAK AMAN: {label_level(k.cmbs_dari[0])} menimpa client_max_body_size; ubah manual lewat TAHAP 3a")
            return 3
    baris = konfig.isi[s.berkas].split("\n")[s.baris_buka - 1]
    if not re.match(r"^\s*server\s*\{\s*(#.*)?$", baris) and not re.match(r"^\s*\{\s*(#.*)?$", baris):
        print(f"TIDAK AMAN: pembuka blok server di {berkas_aman(s.berkas)}:{s.baris_buka} tidak berdiri sendiri di barisnya")
        return 3
    if not re.match(r"^/[A-Za-z0-9._/@+-]*$", s.berkas):
        print("TIDAK AMAN: nama berkas konfigurasi tak lazim; ubah manual lewat TAHAP 3a")
        return 3
    print(f"BERKAS={s.berkas}")
    print(f"BARIS={s.baris_buka}")
    print(f"TAMPIL={berkas_aman(s.berkas)}:{s.baris_buka}")
    return 0


def main(argv):
    if not argv or argv[0] not in ("periksa", "cetak", "rencana-3b"):
        print(__doc__, file=sys.stderr)
        return 2
    host = None
    if argv[0] == "periksa" and len(argv) == 3 and argv[1] == "--host":
        host = argv[2]
    elif len(argv) != 1:
        print("argumen tidak dikenal", file=sys.stderr)
        return 2
    try:
        konfig = Konfig(sys.stdin.read())
        if argv[0] == "periksa":
            return cmd_periksa(konfig, host)
        if argv[0] == "cetak":
            return cmd_cetak(konfig)
        return cmd_rencana(konfig)
    except Galat as e:
        print(f"GALAT: {e}")
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
