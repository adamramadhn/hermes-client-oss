# Deploy rutin

Alur deploy sehari-hari untuk PWA yang berjalan sebagai unit sistem non-root `hermes-client`
(desain dan pengerasan: [`t5-non-root.md`](t5-non-root.md)). Tidak ada `npm`/`node` yang berjalan
sebagai root: root hanya memilih revisi, memeriksa hasil build, dan menukar direktori.

```sh
M=/var/lib/hermes-client/src.git                 # mirror milik root
git -C "$M" fetch -q --prune origin
R=$(git -C "$M" rev-parse refs/heads/main)

U="hc-siapkan-$(date +%s)"
systemd-run --collect --unit="$U" /usr/local/lib/hermes-client/hc-siapkan.sh "$R"
while systemctl is-active --quiet "$U"; do sleep 15; done
journalctl -u "$U" --no-pager | tail -n 40       # harus berakhir "SIAP: …"; bila tidak, jangan lanjut

U="hc-deploy-$(date +%s)"
systemd-run --collect --unit="$U" /usr/local/lib/hermes-client/deploy-swap.sh deploy /opt/hermes-client.incoming
while systemctl is-active --quiet "$U"; do sleep 5; done
tail -n 40 <berkas log deploy>                   # harus berakhir "=== selesai: OK …"
```

Bila aturan nftables untuk user build dipakai (`deploy/nft/hc-t5-build.nft`, unit `hc-t5-nft`),
muat/segarkan dulu (`systemctl reload-or-restart hc-t5-nft`) dan jangan membangun bila gagal.

## Catatan

- **Unit**: skrip memilih otomatis unit yang aktif (unit sistem `hermes-client`); bila service sedang
  mati, yang enabled; lalu satu-satunya yang ter-load; selain itu berhenti dan meminta
  `HC_SYSTEMD_SCOPE=system|user`. `HC_SERVICE` hanya berlaku bersama `HC_SYSTEMD_SCOPE`.
- **Rollback**: `systemd-run --collect --unit="hc-rollback-$(date +%s)" /usr/local/lib/hermes-client/deploy-swap.sh rollback`.
  Bila terputus di tengah jalan: `… deploy-swap.sh recover [--forward]` (ikuti laporan skrip).
- **Log**: build `journalctl -u "hermes-client-build@$R.service"`; PWA `journalctl -u hermes-client`.
- **Skrip dan unit yang terpasang tidak ikut diperbarui oleh deploy.** Bila perubahan menyentuh
  `scripts/deploy-swap.sh`, `scripts/hc-siapkan.sh`, `scripts/hc-build.sh`, `scripts/t5-*.sh`,
  `scripts/hermes-media-acl.sh`, atau `deploy/**` (sensitif, perlu persetujuan pemilik), pasang ulang
  dari commit yang disetujui lalu `systemctl daemon-reload`.
- **Env**: ubah berkas env milik root 0600 yang dipakai `EnvironmentFile=` unit (mis.
  `/etc/hermes-client/env`), lalu `systemctl restart hermes-client`. Jangan membuat `.env*` di direktori
  aplikasi.
