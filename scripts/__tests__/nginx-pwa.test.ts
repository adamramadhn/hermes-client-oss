// scripts/nginx-pwa.py: pemeriksa konfigurasi nginx PWA untuk deploy (lihat docs/auth-rute.md).
// Masukan = teks berbentuk keluaran `nginx -T`.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const PY = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "nginx-pwa.py");

const jalankan = (args: string[], input: string) => {
  const r = spawnSync("python3", ["-I", PY, ...args], { input, encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
};

/** Rakit keluaran `nginx -T` dari {path: isi}; berkas pertama = nginx.conf. */
const T = (berkas: Record<string, string>) =>
  Object.entries(berkas)
    .map(([p, isi]) => `# configuration file ${p}:\n${isi}\n`)
    .join("\n");

const UTAMA = "http {\n    include /etc/nginx/conf.d/*.conf;\n    include /etc/nginx/sites-enabled/*;\n}\n";
const LAIN = "server {\n    server_name layanan-lain.contoh.id;\n    client_max_body_size 1m;\n    location / { proxy_pass http://127.0.0.1:3987; }\n}\n";

const pwa = (isiServer: string, ekstra: Record<string, string> = {}, utama = UTAMA) =>
  T({
    "/etc/nginx/nginx.conf": utama,
    ...ekstra,
    "/etc/nginx/sites-enabled/layanan-lain": LAIN,
    "/etc/nginx/sites-enabled/pwa": `server {\n    listen 443 ssl;\n    server_name pwa.contoh.id;\n${isiServer}}\n`,
  });

const BAIK = "    client_max_body_size 32m;\n    location / {\n        proxy_set_header Host $host;\n        proxy_pass http://127.0.0.1:3900;\n    }\n";

describe("periksa", () => {
  it("konfigurasi benar → exit 0, host cocok", () => {
    const r = jalankan(["periksa", "--host", "pwa.contoh.id"], pwa(BAIK));
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("OK: server #1 (<berkas#3>:1) location /:");
    expect(r.out).toContain("OK: host PWA_HOST ada");
  });

  it("host tidak ada di server_name → gagal", () => {
    expect(jalankan(["periksa", "--host", "lain.contoh.id"], pwa(BAIK)).code).toBe(1);
  });

  it("S1: header dikosongkan di snippet include (tanpa :3900 di snippet) → gagal", () => {
    const r = jalankan(
      ["periksa"],
      pwa("    client_max_body_size 32m;\n    location / {\n        include /etc/nginx/snippets/proxy.conf;\n        proxy_pass http://127.0.0.1:3900;\n    }\n", {
        "/etc/nginx/snippets/proxy.conf": 'proxy_set_header Cf-Access-Jwt-Assertion "";\nproxy_set_header Host $host;\n',
      })
    );
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/\(<berkas#\d+>:1\) menimpa\/mengosongkan header JWT/);
    expect(r.out).not.toContain("snippets");
  });

  it("S1: dua server dalam satu berkas, client_max_body_size hanya di server lain → gagal", () => {
    const r = jalankan(
      ["periksa"],
      T({
        "/etc/nginx/nginx.conf": UTAMA,
        "/etc/nginx/sites-enabled/semua":
          "server {\n    server_name lain.contoh.id;\n    client_max_body_size 32m;\n    location / { proxy_pass http://127.0.0.1:3987; }\n}\nserver {\n    server_name pwa.contoh.id;\n    location / { proxy_pass http://127.0.0.1:3900; }\n}\n",
      })
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain("client_max_body_size 1m (bawaan nginx)");
  });

  it("S1: upstream di berkas lain dikenali sebagai PWA", () => {
    const r = jalankan(
      ["periksa"],
      pwa("    client_max_body_size 30m;\n    location / { proxy_pass http://pwa_backend; }\n", {
        "/etc/nginx/conf.d/upstream.conf": "upstream pwa_backend {\n    server 127.0.0.1:3900;\n    keepalive 8;\n}\n",
      })
    );
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("client_max_body_size 30m");
  });

  it("client_max_body_size diwarisi dari http → OK; location menimpa dengan 1m → gagal", () => {
    const utama = "http {\n    client_max_body_size 32m;\n    include /etc/nginx/sites-enabled/*;\n}\n";
    expect(jalankan(["periksa"], pwa("    location / { proxy_pass http://127.0.0.1:3900; }\n", {}, utama)).code).toBe(0);
    const r = jalankan(["periksa"], pwa("    location / { client_max_body_size 1m; proxy_pass http://127.0.0.1:3900; }\n", {}, utama));
    expect(r.code).toBe(1);
    expect(r.out).toContain("client_max_body_size 1m dari location /");
  });

  it("nilai di luar 26m–32m (100M, 25m, 1g) → gagal; 26m dan 32768k → OK", () => {
    for (const v of ["100M", "25m", "1g"]) expect(jalankan(["periksa"], pwa(`    client_max_body_size ${v};\n    location / { proxy_pass http://127.0.0.1:3900; }\n`)).code, v).toBe(1);
    for (const v of ["26m", "32768k"]) expect(jalankan(["periksa"], pwa(`    client_max_body_size ${v};\n    location / { proxy_pass http://127.0.0.1:3900; }\n`)).code, v).toBe(0);
  });

  it("pewarisan proxy_set_header: http mengosongkan header & server/location tanpa proxy_set_header → gagal", () => {
    const utama = 'http {\n    proxy_set_header Cf-Access-Jwt-Assertion "";\n    include /etc/nginx/sites-enabled/*;\n}\n';
    expect(jalankan(["periksa"], pwa("    client_max_body_size 32m;\n    location / { proxy_pass http://127.0.0.1:3900; }\n", {}, utama)).code).toBe(1);
    // location punya proxy_set_header sendiri → daftar http TIDAK diwarisi (semantik nginx).
    expect(jalankan(["periksa"], pwa(BAIK, {}, utama)).code).toBe(0);
  });

  it("meneruskan $http_cf_access_jwt_assertion boleh; nilai lain / pass_request_headers off / more_clear → gagal", () => {
    const loc = (x: string) => `    client_max_body_size 32m;\n    location / {\n        ${x}\n        proxy_pass http://127.0.0.1:3900;\n    }\n`;
    expect(jalankan(["periksa"], pwa(loc("proxy_set_header Cf-Access-Jwt-Assertion $http_cf_access_jwt_assertion;"))).code).toBe(0);
    expect(jalankan(["periksa"], pwa(loc('proxy_set_header cf-access-jwt-assertion "x";'))).code).toBe(1);
    expect(jalankan(["periksa"], pwa(loc("proxy_pass_request_headers off;"))).code).toBe(1);
    expect(jalankan(["periksa"], pwa(loc("more_clear_input_headers Cf-Access-Jwt-Assertion;"))).code).toBe(1);
  });

  it("tanpa server PWA → gagal; sintaks rusak → exit 2", () => {
    expect(jalankan(["periksa"], T({ "/etc/nginx/nginx.conf": UTAMA, "/etc/nginx/sites-enabled/layanan-lain": LAIN })).code).toBe(1);
    expect(jalankan(["periksa"], pwa("    location / { proxy_pass http://127.0.0.1:3900;\n")).code).toBe(2);
    expect(jalankan(["periksa"], "bukan nginx -T").code).toBe(2);
  });

  it("include file tanpa glob yang tidak ada di nginx -T → exit 2 (gagal-tertutup)", () => {
    expect(jalankan(["periksa"], pwa("    include /etc/nginx/snippets/hilang.conf;\n" + BAIK)).code).toBe(2);
  });
});

describe("cetak (3a)", () => {
  it("mencetak blok server PWA saja, include di-resolve, nilai rahasia disamarkan", () => {
    const r = jalankan(
      ["cetak"],
      pwa("    client_max_body_size 32m;\n    location / {\n        include /etc/nginx/snippets/auth.conf;\n        proxy_pass http://127.0.0.1:3900;\n    }\n", {
        "/etc/nginx/snippets/auth.conf": 'proxy_set_header Authorization "Bearer abcdefghijklmnopqrstuvwxyz0123";\nset $kunci "sangat-rahasia-sekali";\nproxy_set_header X-Real-IP $remote_addr;\n',
      })
    );
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("proxy_set_header <header> <disamarkan>;");
    expect(r.out).toContain("set $<var> <disamarkan>;");
    expect(r.out).toContain("proxy_set_header X-Real-IP $remote_addr;");
    expect(r.out).toContain("proxy_pass http://127.0.0.1:3900;");
    expect(r.out).not.toMatch(/abcdefghijklmnopqrstuvwxyz0123|sangat-rahasia/);
    expect(r.out).not.toContain("layanan-lain.contoh.id");
  });
});

describe("cetak (3a): daftar izin, bukan daftar tolak (review #18 r2 W1)", () => {
  const RAHASIA = /Zq9x|tok3n|kunciAcak|pwRahasia|X9fK2/;
  const r = jalankan(
    ["cetak"],
    pwa(
      [
        "    listen 443 ssl http2;",
        "    listen [::]:443 ssl;",
        "    client_max_body_size 32m;",
        '    if ($http_x_origin_auth != "Zq9x7Kq") { return 403; }',
        "    if ($arg_k = X9fK2) { return 401; }",
        '    location = /cek { return 200 "tok3n-abc"; }',
        "    location /dl {",
        "        secure_link $arg_md5,$arg_expires;",
        '        secure_link_md5 "$secure_link_expires$uri kunciAcak";',
        "        proxy_read_timeout 300s;",
        "        proxy_buffering off;",
        "        ssl_certificate /etc/ssl/certs/pwa.pem;",
        "        proxy_pass http://127.0.0.1:3900;",
        "    }",
        "    location /x { proxy_pass http://u:pwRahasia@127.0.0.1:3999; }",
        "    return 301 https://$host$request_uri;",
        "",
      ].join("\n")
    )
  );

  it("if: variabel dan operator tercetak, operand literal disamarkan", () => {
    expect(r.code, r.out).toBe(0);
    expect(r.out).toMatch(/if \(\$<var> != <disamarkan> \) \{/);
    expect(r.out).toMatch(/if \(\$<var> = <disamarkan>\) \{/);
  });

  it("return: kode tercetak, teks/URL disamarkan", () => {
    expect(r.out).toMatch(/return 200 <disamarkan>;/);
    expect(r.out).toMatch(/return 403;/);
    expect(r.out).toMatch(/return 301 <disamarkan>;/);
  });

  it("direktif di luar daftar (secure_link_md5, secure_link) disamarkan; path, ukuran, on/off, listen, proxy_pass PWA tetap", () => {
    expect(r.out).toMatch(/secure_link_md5 <disamarkan>;/);
    expect(r.out).toMatch(/secure_link <disamarkan>;/);
    for (const x of ["listen 443 ssl http2;", "listen [::]:443 ssl;", "server_name <disamarkan>;", "client_max_body_size 32m;", "proxy_read_timeout <disamarkan>;", "proxy_buffering off;", "ssl_certificate <disamarkan>;", "proxy_pass http://127.0.0.1:3900;", "location <path> {", "location = <path> {"]) {
      expect(r.out).toContain(x);
    }
  });

  it("tak satu pun nilai rahasia tercetak (termasuk userinfo proxy_pass)", () => {
    expect(r.out).not.toMatch(RAHASIA);
    expect(r.out).toMatch(/proxy_pass <disamarkan>;/);
  });
});

describe("nama direktif & pesan galat tidak membocorkan isi (review #18 r3 W1-sisa)", () => {
  it("blok Lua di server PWA: cetak menyamarkan nama 'direktif' isi Lua", () => {
    const r = jalankan(
      ["cetak"],
      pwa('    client_max_body_size 32m;\n    location / {\n        content_by_lua_block { ngx.say("SECRETA"); }\n        proxy_pass http://127.0.0.1:3900;\n    }\n')
    );
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("SECRETA");
    expect(r.out).toContain("content_by_lua_block {");
    expect(r.out).toContain("# <isi Lua disamarkan>");
  });

  it.each([
    ["Lua tanpa ';' di vhost lain", { "/etc/nginx/sites-enabled/lain": 'server { location /l { content_by_lua_block { ngx.say("SECRETB") } } }\n' }, BAIK],
    ["string sebagai direktif", {}, '    location /x { "SECRETE" }\n' + BAIK],
    ["kutip tidak ditutup", {}, '    add_header X "SECRETF;\n' + BAIK],
    ["include tak ada (pola memuat rahasia)", {}, "    include /etc/nginx/SECRETG/x.conf;\n" + BAIK],
  ])("%s → GALAT hanya berkas:baris, tanpa isi", (_, ekstra, isi) => {
    for (const cmd of ["periksa", "cetak", "rencana-3b"]) {
      const r = jalankan([cmd], pwa(isi as string, ekstra as Record<string, string>));
      expect(r.code, r.out).toBe(2);
      expect(r.out).toMatch(/^GALAT: <berkas#\d+>(:\d+)?: /);
      expect(r.out).not.toMatch(/SECRET/);
    }
  });

  it("nilai client_max_body_size tak dikenal → galat tanpa nilai", () => {
    const r = jalankan(["periksa"], pwa("    client_max_body_size SECRETH;\n    location / { proxy_pass http://127.0.0.1:3900; }\n"));
    expect(r.code).toBe(2);
    expect(r.out).not.toContain("SECRETH");
  });
});

describe("path/angka berentropi tinggi disamarkan (review #18 r3 S1)", () => {
  const RAHASIA = /3f9a2c7e11b04d55aa|ab12cd34ef56gh78ij|9f8e7d6c5b4a3f2e1d|q1w2e3r4t5y6u7i8o9|a1b2c3d4e5f6g7h8i9|z9y8x7w6v5u4t3s2r1|98765432101234567|123456|7c1d9e2f3a4b5c6d7e/;
  const isi = [
    "    server_name pwa.contoh.id 7c1d9e2f3a4b5c6d7e.contoh.id;",
    "    client_max_body_size 32m;",
    "    listen 443 ssl;",
    "    location = /hook/3f9a2c7e11b04d55aa9 { return 302 /login/ab12cd34ef56gh78ij; }",
    "    error_page 404 /err/9f8e7d6c5b4a3f2e1d;",
    "    rewrite ^/old /new/q1w2e3r4t5y6u7i8o9 permanent;",
    "    location /k { proxy_pass http://127.0.0.1:3900/k/a1b2c3d4e5f6g7h8i9; }",
    "    ssl_password_file /etc/keys/z9y8x7w6v5u4t3s2r1;",
    "    add_header X-Key 98765432101234567;",
    "    set $pin 123456;",
    "    proxy_read_timeout 300s;",
    "    location /api/gw/stream { proxy_pass http://127.0.0.1:3900; }",
    "",
  ].join("\n");

  it("cetak: tak satu pun rahasia; struktur tetap terbaca", () => {
    const r = jalankan(["cetak"], pwa(isi));
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(RAHASIA);
    for (const x of [
      "location = <path> {",
      "return 302 <disamarkan>;",
      "error_page 404 <disamarkan>;",
      "proxy_pass http://127.0.0.1:3900<path>;",
      "ssl_password_file <disamarkan>;",
      "add_header <header> <disamarkan>;",
      "set $<var> <disamarkan>;",
      "server_name <disamarkan> <disamarkan>;",
      "listen 443 ssl;",
      "location /api/gw/stream {",
    ]) {
      expect(r.out).toContain(x);
    }
  });

  it("periksa: label server/location juga disamarkan", () => {
    const r = jalankan(["periksa"], pwa(isi));
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(RAHASIA);
    expect(r.out).toContain("location <path>:");
  });
});

describe("rencana-3b", () => {
  it("satu server PWA tanpa client_max_body_size → BERKAS + BARIS pembuka", () => {
    const r = jalankan(["rencana-3b"], pwa("    location / { proxy_pass http://127.0.0.1:3900; }\n"));
    expect(r.code, r.out).toBe(0);
    expect(r.out).toBe("BERKAS=/etc/nginx/sites-enabled/pwa\nBARIS=1\nTAMPIL=<berkas#3>:1\n");
  });

  it("sudah benar → SUDAH", () => {
    expect(jalankan(["rencana-3b"], pwa(BAIK)).out).toBe("SUDAH\n");
  });

  it.each([
    ["dua server PWA", T({
      "/etc/nginx/nginx.conf": UTAMA,
      "/etc/nginx/sites-enabled/pwa": "server {\n    server_name a;\n    location / { proxy_pass http://127.0.0.1:3900; }\n}\nserver {\n    server_name b;\n    location / { proxy_pass http://127.0.0.1:3900; }\n}\n",
    })],
    ["server sudah punya nilai salah", pwa("    client_max_body_size 1m;\n    location / { proxy_pass http://127.0.0.1:3900; }\n")],
    ["location menimpa", pwa("    location / { client_max_body_size 1m; proxy_pass http://127.0.0.1:3900; }\n")],
    ["masalah header", pwa('    location / { proxy_set_header Cf-Access-Jwt-Assertion ""; proxy_pass http://127.0.0.1:3900; }\n')],
    ["pembuka blok tidak berdiri sendiri", T({
      "/etc/nginx/nginx.conf": UTAMA,
      "/etc/nginx/sites-enabled/pwa": "server { server_name a; location / { proxy_pass http://127.0.0.1:3900; } }\n",
    })],
  ])("%s → exit 3 (tidak aman)", (_, input) => {
    const r = jalankan(["rencana-3b"], input);
    expect(r.code, r.out).toBe(3);
    expect(r.out).toContain("TIDAK AMAN");
  });
});

// ── Kosakata tertutup (review #18 r4) ───────────────────────────────────────

describe("kamus tertutup: temuan spesifik review #18 r4", () => {
  const cetak = (isi: string, ekstra: Record<string, string> = {}) => jalankan(["cetak"], pwa(isi, ekstra));

  it("W1: nama berkas include tidak tercetak (hanya <berkas#n>)", () => {
    const r = cetak("    include /etc/nginx/snippets/ZzRahasiaInclude.conf;\n" + BAIK, {
      "/etc/nginx/snippets/ZzRahasiaInclude.conf": "proxy_set_header X-Real-IP $remote_addr;\n",
    });
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/ZzRahasiaInclude|snippets|sites-enabled|\/etc\/nginx/);
    expect(r.out).toMatch(/# <berkas#\d+>:1$/m);
  });

  it("W2: argumen listen di luar kamus disamarkan", () => {
    const r = cetak("    listen 127.0.0.1:3900 QwRahasiaListen;\n    listen unix:/run/QwSock.sock;\n    listen 99999;\n    listen 10.1.2.3:8080;\n" + BAIK);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/QwRahasiaListen|QwSock|99999|10\.1\.2\.3/);
    expect(r.out).toContain("listen 127.0.0.1:3900 <disamarkan>;");
    expect(r.out).toContain("listen 443 ssl;");
  });

  it("W3: path ber-* dan path di luar daftar → <path>", () => {
    const r = cetak("    location /api/gw/*RahasiaBintang* { proxy_pass http://127.0.0.1:3900; }\n" + BAIK);
    expect(r.out).not.toContain("RahasiaBintang");
    expect(r.out).toContain("location <path> {");
  });

  it("S: token huruf saja / base64url tanpa angka di path, server_name, host proxy_pass, alias", () => {
    const r = cetak(
      [
        "    server_name abcdefghijklmnop.contoh.id qwertyuiopasdfgh;",
        "    location /abcdefghijklmnopq { alias /srv/qwertyuiopasdfghjk/; }",
        "    location /b { proxy_pass http://zxcvbnmasdfghjklq:3900; }",
        "    location /c { proxy_pass http://127.0.0.1:3900/aBcD-eFgH_iJkLmNoP; }",
        "",
      ].join("\n") + BAIK
    );
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toMatch(/abcdefghijklmnop|qwertyuiopasdfgh|zxcvbnmasdfghjklq|aBcD-eFgH_iJkLmNoP/);
  });

  it("S: nama direktif hex huruf kecil / tak dikenal → <direktif>", () => {
    const r = cetak("    deadbeefcafebabe1234 on;\n    my_custom_secret_directive x;\n" + BAIK);
    expect(r.out).not.toMatch(/deadbeefcafebabe1234|my_custom_secret_directive/);
    expect(r.out).toMatch(/^\s+<direktif> on;/m);
  });

  it("catatan: nama $var di luar daftar bawaan → $<var>; bawaan tetap", () => {
    const r = cetak("    if ($http_x_rahasia_kunci = 1) { return 403; }\n    location /d { proxy_set_header Host $host; proxy_set_header X-Real-IP $remote_addr$rahasia_v; proxy_pass http://127.0.0.1:3900; }\n" + BAIK);
    expect(r.out).not.toMatch(/rahasia/);
    expect(r.out).toContain("if ($<var> = <disamarkan>) {");
    expect(r.out).toContain("proxy_set_header X-Real-IP $remote_addr$<var>;");
  });

  it("catatan: client_max_body_size >= 9 digit tidak tercetak di pesan periksa", () => {
    const r = jalankan(["periksa"], pwa("    client_max_body_size 123456789;\n    location / { proxy_pass http://127.0.0.1:3900; }\n"));
    expect(r.code).toBe(1);
    expect(r.out).not.toContain("123456789");
    expect(r.out).toContain("client_max_body_size <disamarkan> dari server");
  });
});

// ── Fuzz regresi: token acak di semua posisi, tak satu pun boleh tercetak ───────────

const FUZZ = path.join(path.dirname(new URL(import.meta.url).pathname), "nginx-pwa-fuzz.py");

describe("fuzz regresi kebocoran (review #18 r4)", () => {
  it("2000 konfigurasi acak (4 alfabet × posisi include/listen/path*/server_name/direktif/$var/Lua/string/…): 0 token tercetak", () => {
    const r = spawnSync("python3", ["-I", "-B", FUZZ, PY, "20261207", "1000"], { encoding: "utf8" });
    expect(r.status, r.stderr).toBe(0);
    const hasil = JSON.parse(r.stdout) as { jumlah: number; galat: { valid: number; rusak: number }; bocor: unknown[]; nbocor: number };
    expect(hasil.jumlah).toBe(6000);
    // Varian sah terparse penuh (semua posisi diuji di periksa/cetak/rencana); varian rusak selalu GALAT.
    expect(hasil.galat).toEqual({ valid: 0, rusak: 3000 });
    expect(hasil.nbocor, JSON.stringify(hasil.bocor, null, 1)).toBe(0);
    // Tidak meninggalkan bytecode di scripts/ (stamp-build menolak tree kotor saat deploy).
    expect(existsSync(path.join(path.dirname(PY), "__pycache__"))).toBe(false);
  }, 60_000);
});
