/**
 * Bentuk `versi` approval dari Cairn: 16 karakter heksadesimal huruf kecil.
 * Dipakai client (kartu) dan server (proxy); hanya nilai berbentuk ini yang diteruskan.
 */
export const VERSI = /^[0-9a-f]{16}$/;
