# Hermes Immersive Voice: desain (Tier 2 streaming TERKIRIM)

> **Status:** **Tier 1** (push-to-talk), **Tier 2** (suara balasan, kini dengan transport
> streaming `gateway-stream` — lihat §9), dan **mode hands-free** (Tahap 3-lite, §8) sudah
> berjalan. Yang dijelaskan di §1–§7 untuk mode imersif penuh (partial realtime, barge-in
> suara) masih butuh pekerjaan di sisi host Hermes dulu.
> Fakta diverifikasi terhadap gateway live per 2026-11-27.

## 1. Alur ujung ke ujung (target)

```
 mic (getUserMedia, AEC+NS)
   │  AudioWorklet → PCM s16le mono 16 kHz, frame 20–40 ms
   ▼
 PWA ──WS relay──► gateway  WS /api/audio/transcribe-stream
   │                 client → {"sample_rate":16000}, frame biner PCM…, {"eos":true}
   │                 server → {"type":"partial","text"} … {"type":"final","transcript"}
   ▼
 composer menampilkan partial secara live
   │  final + jeda VAD (~700 ms) → auto-send (mode imersif) / tinjau dulu (mode biasa)
   ▼
 prompt.submit (WS /api/ws, sudah dipakai PWA) → turn agen
   │  message.delta mengalir (sudah dipakai PWA)
   ▼
 PWA ──WS relay──► gateway  WS /api/audio/speak-stream
   │                 client → {"text": delta…} bertahap, {"done":true}
   │                 server → {"type":"start","sample_rate":N,"channels":1}, frame PCM, {"type":"end"}
   ▼
 AudioContext memutar PCM per kalimat (bicara tumpang-tindih dengan generasi teks)

 Barge-in: VAD mendeteksi user bicara saat playback →
   1) kirim {"stop":true} ke speak-stream (atau tutup socket) → audio berhenti seketika
   2) (opsional) session.interrupt kalau turn masih berjalan
   3) mulai segmen transcribe-stream baru
```

Di sisi UI, PWA sudah disiapkan untuk pergantian transport ini:
- `src/lib/voice/speech.ts`: `ReplySpeaker` hanya bergantung pada interface `SpeechTransport` (`prepare` / `play` / `stop`). Transport `speak-stream` tinggal jadi satu kelas baru. Toggle, tombol stop dan barge-in tidak berubah.
- `src/components/chat/use-voice-recorder.ts`: state `recording → transcribing` bisa diberi status `partial` tanpa mengubah composer.

## 2. Matriks kapabilitas

| Komponen | Hari ini di host ini | Yang dibutuhkan |
|---|---|---|
| Batch STT `POST /api/audio/transcribe` (JSON `{data_url, mime_type}`, ≤ 25 MB) | Route ada dan dipakai Tier 1, **tetapi tidak ada provider STT**: setiap panggilan mengembalikan 400 "No STT provider available". Blok `stt.openai` (whisper-1) tidak punya `api_key`/`base_url`, jadi gateway LLM kompatibel OpenAI belum tersambung | Konfigurasi provider STT di host (lihat §3) |
| Bahasa STT per request | **Tidak ada.** Route tidak punya field bahasa. Bahasa diambil dari `stt.<provider>.language` > `stt.language` (saat ini `en`) | `stt.openai.language: id` (atau hook `pre_transcription`) di host |
| Live STT `WS /api/audio/transcribe-stream` | 404 di host ini; `voice-config` melaporkan `streaming: false` | Socket/surface diaktifkan, `stt.openai.streaming_model` (OpenAI Realtime transcription, butuh kunci OpenAI asli), dan tiket socket `POST /api/webapp/socket-ticket?socket=…` |
| Batch TTS `POST /api/audio/speak` (`{text}` saja) | Jalan. Edge TTS, ~1 s per kalimat saat hangat, ~21 s saat dingin (sudah di-warm lewat `tts-lease`). **Suara default `en-US-AriaNeural`**, tidak bisa dipilih per request | `tts.edge.voice: id-ID-GadisNeural` (atau `id-ID-ArdiNeural`) di host |
| Streaming TTS `WS /api/audio/speak-stream` | 404 di host ini | Socket diaktifkan dan tiket socket |
| Barge-in di server | Ada di protokol speak-stream (`{"stop":true}`) | Ikut aktif bersama speak-stream |
| GPT-Live full-duplex (`/api/audio/voice-live/*`) | `available: false` (tidak ada `OPENAI_API_KEY`) | Kunci OpenAI, plus PWA mengimplementasikan data channel delegasi |
| Relay WebSocket di PWA | Belum ada. Route handler Next tidak bisa upgrade WebSocket | Sidecar WS kecil (atau custom server Next) yang meneruskan socket ke gateway server-side; token tidak pernah ke browser |
| Suara id-ID di perangkat (fallback Tier 2) | Tergantung HP (Android + Google TTS biasanya punya `id-ID`) | Tidak ada |

## 3. Yang harus diaktifkan oleh orkestrator di host

1. **STT batch (wajib, Tier 1 tidak berguna tanpanya).** Pilih salah satu:
   - `stt.provider: openai`, `stt.openai.base_url: <gateway LLM kompatibel OpenAI>/v1`, `stt.openai.api_key: …`, model `whisper-1`. Verifikasi dulu bahwa gateway itu melayani `/v1/audio/transcriptions`.
   - `GROQ_API_KEY` (whisper-large-v3-turbo, murah dan cepat).
   - faster-whisper lokal (gratis, tapi CPU kecil lambat untuk model besar).
2. **Bahasa STT Indonesia:** `stt.<provider>.language: id`. Perhatikan bahwa ini juga berlaku untuk platform lain yang memakai provider yang sama. Alternatifnya hook `pre_transcription` yang menyetel `id` hanya untuk `source="voice_mode"` / web.
3. **Suara TTS Indonesia:** `tts.edge.voice: id-ID-GadisNeural`. Setelah itu set `VOICE_GATEWAY_TTS_LANG=id` di env layanan PWA dan restart PWA. Tier 2 lalu otomatis memakai audio server, bukan suara perangkat.
4. **Untuk imersif:** aktifkan `transcribe-stream` + `speak-stream` di listener ini, siapkan provider streaming STT (OpenAI Realtime) dan kunci OpenAI, lalu pastikan endpoint tiket socket bisa dipanggil dengan token gateway.

## 4. Ekspektasi latensi

| Tahap | Tier 1/2 (batch, hari ini) | Imersif (streaming) |
|---|---|---|
| Bicara → teks | durasi rekaman + upload + STT batch ≈ 1–3 s setelah stop | partial < 300–500 ms, final ~300 ms setelah jeda |
| Teks → turn mulai | ~0.3–1 s (prompt.submit) | sama |
| Turn → suara pertama | menunggu turn **selesai**, lalu chunk pertama ≈ 1 s (Edge hangat) | kalimat pertama saat masih dihasilkan ≈ 0.5–1 s setelah delta pertama |
| Barge-in | instan di klien (pause `<audio>`) | instan di klien + server berhenti sintesis |
| Cold start TTS | ~21 s (dimitigasi `tts-lease` saat toggle dinyalakan) | sama, mitigasi sama |

## 5. Estimasi biaya per menit (perkiraan, cek ulang harga terkini)

| Layanan | Harga kasar | Catatan |
|---|---|---|
| OpenAI whisper-1 / gpt-4o-transcribe | ≈ $0.006 / menit audio | harga lewat gateway LLM kompatibel OpenAI mungkin berbeda (belum diketahui) |
| gpt-4o-mini-transcribe | ≈ $0.003 / menit | |
| Groq whisper-large-v3-turbo | ≈ $0.04 / jam (≈ $0.0007 / menit) | |
| OpenAI Realtime transcription (streaming) | ≈ $0.006 / menit | dibutuhkan untuk partial live |
| Edge TTS | gratis | tanpa SLA; bisa dibatasi Microsoft |
| OpenAI tts-1 / gpt-4o-mini-tts | ≈ $15 / 1 juta karakter ≈ $0.01–0.015 / menit ucapan | ~800–900 karakter per menit |
| GPT-Live full-duplex | ≈ $0.03–0.06 / menit masuk, $0.10–0.20 / menit keluar | belum termasuk biaya turn Hermes yang didelegasikan |
| Suara perangkat (speechSynthesis) | gratis, on-device | kualitas tergantung HP |

Contoh: 30 menit percakapan per hari dengan Whisper + Edge ≈ $0.18/hari (≈ $5.4/bulan) untuk STT. TTS-nya gratis.

## 6. Batasan browser (Brave/Chrome Android, PWA terpasang)

- **Mikrofon:** butuh HTTPS dan izin per origin. Kalau ditolak, user harus membukanya lewat ikon ⓘ/gembok → Izin situs → Mikrofon. PWA tidak bisa membuka halaman pengaturan itu secara langsung.
- **Autoplay:** audio hanya boleh mulai setelah ada ketukan. Tier 2 membuka kunci `<audio>` dan `speechSynthesis` di dalam ketukan toggle. Kalau tetap diblokir, toggle mati sendiri dan meminta user mengetuk lagi.
- **Layar mati atau PWA di background:** rekaman dan playback berhenti. Mode imersif hanya realistis saat layar menyala (pertimbangkan Wake Lock API).
- **Web Speech recognition** (`webkitSpeechRecognition`) sengaja tidak dipakai: prosesnya di cloud Google dan tidak andal di PWA terpasang.
- **MediaRecorder:** Chrome/Brave menghasilkan `audio/webm;codecs=opus`, Safari `audio/mp4`. Keduanya diterima gateway.

## 7. Urutan implementasi yang disarankan (setelah host siap)

1. Aktifkan STT batch dan bahasa `id` di host. Tier 1 langsung berguna tanpa perubahan kode.
2. Set suara Edge Indonesia dan `VOICE_GATEWAY_TTS_LANG=id`. Tier 2 pindah ke audio server tanpa perubahan kode.
3. Sidecar relay WS di PWA, lalu transport `speak-stream` (bicara selagi turn berjalan, barge-in `{"stop":true}`).
4. `transcribe-stream` dengan AudioWorklet PCM 16 kHz, partial live di composer, fallback otomatis ke `POST /api/audio/transcribe` kalau socket mengembalikan 404 atau `{"type":"error"}`.
5. Mode imersif: VAD auto-send, barge-in VAD saat playback, Wake Lock. Perkiraan 4–6 hari setelah langkah 1–2.

## 8. Yang SUDAH dikirim: mode hands-free (Tahap 3-lite)

Loop batch, bukan partial realtime. Kodenya ada di `src/components/chat/use-hands-free.ts`.

- **Alur:** mic terbuka terus → VAD RMS (AnalyserNode) memotong ucapan → PCM di memori diubah jadi WAV 16 kHz → `POST /api/gw/audio/transcribe` → kirim otomatis → turn agen → suara balasan (kini streaming, §9) → kembali mendengarkan.
- **Jeda akhir VAD (`SPEECH_END_MS`):** 650 ms (sebelumnya 900 ms). STT sudah cepat (Groq ≈ 0,6 s), jadi penantian hening di ekor ucapan mendominasi latensi hands-free; 650 ms masih cukup memotong suku kata/breath penutup tanpa menggunting. Ambang floor, pre-roll, echo-guard, dan batas 30 s tidak berubah.
- **Echo:** selama agen bekerja dan selama TTS diputar, VAD dijeda dan track mic dimatikan. Akibatnya **barge-in dengan suara tidak tersedia** tanpa headphone. Barge-in hanya lewat ketukan: di area chat atau di toggle hands-free — ketukan itu kini sekaligus mengirim `{"stop":true}` ke socket speak-stream (barge-in server, §9).
- **Barge-in suara (eksperimen, toggle "Barge-in suara", default OFF):** saat state SPEAKING saja, mic tetap hidup dan VAD tetap diberi makan — AEC browser (`echoCancellation: true`) memusnahkan audio speaker dari mic. Speech berkelanjutan ≥300 ms di atas floor memulai rekaman (TTS di-duck ke 20%, `setTargetAtTime`); di VAD end (maks 4 s) fragmen diklasifikasi lewat batch STT SELAGI masih di-duck. Transkrip kosong/gagal/timeout 3 s, atau ≤2 kata seluruhnya backchannel → volume kembali 100%, TTS lanjut. Selain itu → barge-in ketukan dijalankan (stop playback + `{"stop":true}` + interrupt turn RUNNING) dan ucapan itu jadi giliran hands-free normal. Konstanta + komentar risiko AEC: `src/lib/voice/bargein.ts`.
- **Wake Lock:** selama hands-free aktif, screen wake lock diminta (`navigator.wakeLock.request("screen")`) — best-effort, gagal senyap tanpa mengubah perilaku suara; dilepas saat off/dijeda dan di-acquire ulang setelah browser melepasnya saat tab hidden.
- **Mute (tombol di baris chip hands-free):** membisukan AUDIO BALASAN saja tanpa keluar dari mode — playback berjalan dipotong seketika (streamed + batch + filler), turn TIDAK di-interrupt (bukan barge-in, tanpa `{"stop":true}`), sintesis berikutnya dibuang di gate, mic/VAD tetap berjalan. Unmute berlaku dari sintesis berikutnya (reply/turn berikutnya, atau sisa turn yang masih streaming) — teks yang terlewat saat mute tidak diputar ulang. Reset ke unmute tiap exit; tidak persist.
- **Latensi:** tahap `vad_end` → `transcript` → `submit` → `first_delta` → `first_audio` dicetak via `console.debug("[voice-timing] …")` (epoch ms, tanpa isi teks) hanya di jalur hands-free/streaming — pakai ini untuk mengukur, jangan tebak. Barge-in suara menambah stage `bargein_classify` (epoch ms setelah keputusan klasifikasi).

## 9. Yang SUDAH dikirim: transport streaming `gateway-stream` (Tier 2)

Suara balasan tidak lagi menunggu reply lengkap + POST batch (`POST /api/gw/audio/speak`):
selama LLM masih menghasilkan teks, delta dikirim ke gateway socket speak-stream dan PCM per
calimat (dipotong `SentenceChunker` di server) diputar begitu tiba — **speech overlaps
generation**. Total latensi suara pertama turun dari ~4–7 s (reply penuh + cold/warm TTS) ke
ratusan ms setelah delta pertama (warm).

### Jalur (browser TIDAK PERNAH bicara langsung ke gateway)

```
Reply deltas (message.delta)
  │  POST /api/gw/audio/speak-stream           → server buka WS gateway, balas {id}
  │  GET  /api/gw/stream/speak/<id>   (SSE, di bawah /api/gw/stream → tanpa buffering nginx)
  │      event: start  {"sample_rate":N,"channels":1}
  │      event: chunk  {"audio":"<base64 PCM int16 mono>"}
  │      event: end | fallback | error | closed
  │  POST /api/gw/audio/speak-stream/<id>/text  {"text": delta}   (berkali-kali)
  │  POST /api/gw/audio/speak-stream/<id>/done                   (reply selesai)
  │  POST /api/gw/audio/speak-stream/<id>/stop                   (barge-in)
  ▼
AudioContext: base64 → Int16 → AudioBuffer, dijadwalkan sesuai sample_rate frame start
```

Server relay (`src/lib/voice/speak-stream-relay.ts` + route di atas): satu gateway WS per
sesi, credential ladder persis `manager.ts` — loopback `?token=` dulu; kalau socket ditutup
4401, mint tiket sekali pakai `POST /api/webapp/socket-ticket?socket=speak-stream`, lalu
`POST /api/auth/ws-ticket` (tiket tanpa nama membuka speak-stream; socket ini bukan
OWN_TICKET_SOCKET). Session map: id randomUUID (tidak terbakal), TTL idle 20 s untuk sesi
tak terklaim, grace 5 s pasca frame terminal, maksimum 8 sesi; SSE ditutup = `{"stop":true}`
+ teardown (barge-in server).

### Perilaku per mode suara (`src/lib/voice/speech.ts`, `GatewayStreamSpeaker`)

- **Suara: penuh** — delta markdown mengalir ke socket saat generasi berjalan; di
  `message.complete`, tail yang belum terkirim dikirim lalu `{"done":true}`.
- **Suara: rangkuman** (default) — delta TIDAK diumpankan; saat reply selesai, teks
  rangkuman (hasil summarizer) dikirim sebagai SATU frame `text` + `done`; server yang
  memotong kalimat. Pre-warm sesi tetap terjadi dari delta pertama (socket + resolusi
  provider siap sebelum rangkuman selesai).
- **Transport perangkat (id-ID)** — tanpa speak-stream; alur batch lama apa adanya.
- **Barge-in:** ketuk area chat / tombol stop / kirim pesan baru / mulai turn baru →
  `stop()` memotong playback lokal DAN mengirim `{"stop":true}` (server berhenti sintesis).
  Reply yang sudah di-barge-in tidak diucapkan ulang saat `message.complete` tiba.
- **Pre-warm:** toggle Suara ON → `tts-lease` aktif (`warmGatewayTts(true)`); hands-free
  menegaskan ulang lease saat start; OFF → dilepas.

### Kontrak fallback (tidak pernah mati diam)

Kegagalan apa pun — POST open gagal, SSE tidak bisa dibuka, frame `error`/`closed`, frame
`fallback` (sintesis per kalimat tidak menghasilkan audio; ini satu-satunya saat jalur POST
batch dipakai — provider Edge default tetap mengalir per kalimat DI DALAM socket), atau `done`
tanpa frame akhir dalam 30 s — memotong audio lokal dan menyerahkan teks yang **belum
dibacakan** ke transport batch existing (`ReplySpeaker` → `resolveIndonesianTransport`):

- Gagal sebelum ada audio: seluruh teks yang dimaksudkan dibacakan via batch (penuh: delta
  yang sudah masuk; rangkuman: jalur `speakReply` normal — gaya diresolusi ulang).
- Gagal setelah audio mengalir: sisanya diestimasi dari durasi PCM terjadwal (≈ 13 karakter/detik,
  dipotong di tepi kalimat) dan dibacakan via batch; di `message.complete`, hanya tail setelah
  bagian yang diserahkan ke batch yang dilengkapi.
- Barge-in disengaja TIDAK memicu fallback.

### Debug cepat
`console.debug("[voice-stream] fallback: <alasan>")` saat jatuh ke batch (tanpa isi teks);
`[voice-timing] first_audio` menandai PCM pertama terjadwal.

## Troubleshooting

- **Transkripsi mendadak sangat lambat (30-50 detik):** cek blok `stt:` di konfigurasi Hermes — `stt.provider` pernah terflip `groq → local` oleh penulisan settings lain. Kembalikan dengan `hermes config set stt.provider groq`; gateway membaca config per-request, tanpa restart.
