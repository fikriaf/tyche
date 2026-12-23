# Usulan roadmap Tyche dari demo ke pilot

Dasar penilaian adalah commit `030cdb2` pada 23 Desember 2026. Jadwal dan angka keberhasilan di bawah adalah target eksperimen. Asumsinya dua developer, salah satunya juga menangani riset pengguna, enam minggu, satu komputer per tim, dan dana uji saja.

## Keputusan produk

**Bantu pengelola keuangan menjaga saldo pembayaran di Base tetap cukup dan menjelaskan setiap USDC yang keluar dari Stellar.** Satu siklus selesai ketika pemilik bisa mencocokkan dana yang tiba, biaya, pengeluaran dan sisa batas pengiriman, lalu menjalankan siklus berikutnya.

[Dokumen produk](product.md) menyebut belum ada wawancara pengguna atau pilot. Pengguna awal yang ingin kita temui adalah tim yang sudah menyimpan USDC di Stellar, memakai satu wallet Base khusus untuk pembayaran rutin, dan memiliki satu penanggung jawab treasury. Misalnya tim yang membayar vendor mingguan. Pengelola keuangan memakai produk, pemilik kunci menyetujui kebijakan, dan pimpinan yang menanggung biaya operasional menjadi calon pembeli. Pada pilot, satu orang boleh merangkap ketiganya.

Alasan memilih Tyche yang perlu diuji adalah gabungan tujuan yang disetujui, batas dana di luar Stellar, dan bukti pengiriman lintas jaringan. Sebagai pembanding, [fitur spending limit Safe](https://help.safe.global/articles/9640607537-spending-limits-and-the-proposer-role) membatasi nominal per token tetapi membiarkan pengguna memilih penerima. Tyche membatasi tujuan pengisian oleh agen. Pemilik wallet Base tetap mengendalikan pembayaran selanjutnya. Tanda tangan ML-DSA-65 melindungi otorisasi treasury di Stellar, dengan [cakupan dan batas yang dijelaskan di repo](../SECURITY.md).

## Mengapa rekonsiliasi didahulukan

| Bukti dari versi sekarang | Dampak bagi pengguna | Keputusan |
|---|---|---|
| Simulasi [aturan agen](../backend/src/rule.ts) dengan [batas bawaan](../backend/src/config.ts), saldo Base habis setiap hari dan tanpa pencatatan. Empat pengiriman bruto masing-masing 100 USDC pada empat hari berbeda menghabiskan batas 400 USDC. | Hari kelima isi ulang berhenti meskipun saldo Base nol. Kontrak bekerja sesuai desain. | Tampilkan sisa kapasitas dan ingatkan pemilik sebelum pengisian berikutnya terhambat. |
| Dalam simulasi 21 transfer, satu pengiriman lama 25 USDC tertunda, 20 pengiriman baru sudah tiba dengan total 40 USDC, saldo Base 40 USDC, dan eksposur 65 USDC. [UI](../frontend/src/treasury.ts) menyarankan 25 USDC sebagai pengeluaran karena hanya memakai daftar terbaru. [Server](../backend/src/server.ts) sudah menghitung keseluruhan. | Pengeluaran sebenarnya nol pada contoh ini. Persetujuan yang salah bisa membebaskan kapasitas terlalu besar. [Total kumulatif di kontrak](../smart-contract/treasury/src/lib.rs) hanya bisa naik. | Gunakan agregat server, tampilkan semua pengiriman terbuka dan minta bukti sebelum menawarkan pencatatan. |
| [Skrip testnet](../scripts/e2e-testnet.ts) bisa mengirim sendiri bila kuotasi biaya tidak tersedia. Permintaan baca lewat [klien repo](../backend/src/remote.ts) dan curl dari jaringan ini gagal karena nama sertifikat TLS tidak cocok. | Keberhasilan bridge dan keberhasilan agen otomatis perlu diuji terpisah. Hasil ini hanya berlaku untuk lingkungan uji tersebut. | Periksa koneksi lebih awal, pertahankan validasi TLS, hentikan pengiriman saat kuotasi tidak valid, dan uji dari lingkungan kedua. |

## Alur yang akan diuji bersama pengguna

1. **Coba tanpa kunci.** Pakai ulang [simulator aturan](../frontend/src/docs/refill.tsx) dengan data contoh atau riwayat yang disamarkan. Perlihatkan kapan agen akan mengisi, perkiraan biaya, dan kapan batas akan menghentikannya.
2. **Siapkan pilot.** Tampilkan jaringan, status Stellar RPC, Base RPC, biaya Circle dan saldo pembayar biaya. Hubungkan signer desktop, verifikasi cadangan di perangkat, lalu periksa alamat tujuan lengkap. Kunci browser tetap untuk demo lokal.
3. **Setujui aturan.** Pisahkan ambang dan target saldo yang mengatur keputusan agen dari batas yang ditegakkan kontrak. Tampilkan skenario sebelum dan sesudah. Pemilik menyetujui wallet dan batas melalui signer.
4. **Pantau pengisian.** Satu bukti per pengiriman memuat alasan, nominal bruto, biaya aktual jika diketahui, nominal bersih, waktu, bukti Stellar dan Base, serta tindakan berikutnya. Bedakan saldo siap pakai dari dana dalam perjalanan.
5. **Tangani pengecualian.** Jika bukti belum lengkap, tampilkan “Belum terverifikasi”. Tahan pengiriman pengganti untuk kebutuhan yang sama. Jika penerusan gagal, pandu operator memeriksa dan menyelesaikan pesan yang sama. Jika ada aktivitas tidak dikenal, utamakan pembekuan dan peninjauan.
6. **Tutup periode.** Tinjau biaya, pembayaran, dana kembali, setoran eksternal dan selisih yang belum jelas. Pemilik menyetujui jumlah yang terverifikasi melalui signer. Tampilkan dampak pada kapasitas sebelum tanda tangan, lalu ekspor laporan dengan memperluas [contoh CSV](../examples/export.ts).

Contoh dari [catatan testnet repo](../README.md#status) menunjukkan 10 USDC keluar dan 9,90 USDC tiba. Laporan harus menjelaskan biaya 0,10 USDC secara terpisah. Pencatatan `record_return` mengubah perhitungan eksposur. Memindahkan USDC kembali dari Base membutuhkan transaksi tersendiri.

## Rencana enam minggu

| Waktu | Produk dan bisnis | Pekerjaan teknis | Syarat lanjut |
|---|---|---|---|
| Minggu 1–2 | Wawancarai 8–10 operator. Minta mereka menceritakan tiga pengisian terakhir, siapa yang menyetujui, waktu kerja, dan akibat keterlambatan. | Perbaiki perhitungan transfer terbuka. Pisahkan tes otomatis dan manual. Tambahkan pemeriksaan jaringan serta status terstruktur. | Ada dua tim dengan kebutuhan berulang yang mau mencoba. Skenario 21 transfer lulus. Hasil tes otomatis tidak bisa lulus melalui jalur manual. |
| Minggu 3–4 | Uji alur dari simulasi hingga bukti penerimaan dengan orang yang belum pernah memakai Tyche. | Simpan bukti per transfer, tampilkan status belum terverifikasi, uji pemulihan setelah restart, dan mulai rekonsiliasi dengan tinjauan pemilik. | Target 10 pengisian otomatis berturut-turut di testnet dengan bukti kedua sisi. Nol pengiriman ganda pada uji gangguan lokal. Jika gagal, pilot tetap simulasi atau baca-saja. |
| Minggu 5–6 | Dampingi hingga tiga tim selama dua siklus mingguan. Bandingkan dengan proses manual mereka. | Rilis daftar pengecualian, laporan CSV dan satu kanal peringatan dari server. Latih pemulihan bersama operator. | Dua tim menyelesaikan kedua siklus. Median waktu kerja aktif untuk tugas yang sama turun minimal 50%. Satu calon pembeli menyetujui ruang lingkup dan harga pilot lanjutan. |

Jika sulit menemukan dua tim dengan kebutuhan berulang pada akhir minggu kedua, hentikan perluasan fitur. Gunakan sisa waktu untuk menguji laporan baca-saja dengan riwayat transaksi yang disamarkan. Jangan menganggap keberhasilan sepuluh transfer uji sebagai persetujuan penggunaan dana nyata.

### Urutan implementasi dan kriteria penerimaan

**1. Satu angka untuk dana dalam perjalanan.** Tambahkan `onTheWay` ke tipe respons frontend. Samakan angka di ringkasan, peta dana, chat dan notifikasi. Pisahkan daftar aktivitas terbaru dari semua transfer terbuka. Agregat ini membantu menghitung dana yang dicadangkan, tetapi belum membuktikan pengeluaran. Bila wallet berganti, ada setoran eksternal, atau bukti belum lengkap, tandai selisih untuk ditinjau. Uji dengan 21 transfer, saldo kosong, RPC terlambat dan pergantian wallet.

**2. Bukti agen berjalan sendiri.** Tambahkan mode ketat ke skrip testnet. Catat nomor urut awal dan hanya terima transfer baru dari loop server. Cocokkan tujuan, transaksi asal dan bukti penerimaan di Base. Saat biaya tidak tersedia, keluarkan alasan yang terbaca mesin, misalnya `FEE_UNAVAILABLE`, tanpa mengirim transaksi. Tolak alamat kosong dan alamat demo di testnet. [Ringkasan UI](../frontend/src/news.ts) saat ini menafsirkan kalimat bahasa Inggris untuk menentukan status.

**3. Pemulihan tanpa pembayaran ganda.** Pertahankan pencatatan sebelum pengiriman dan satu antrean transaksi. Di [server](../backend/src/server.ts), hapus asumsi bahwa hilangnya riwayat RPC dan ketiadaan laporan gagal berarti dana telah tiba. Simpan ID pesan, bukti penerimaan, biaya dan nomor blok saat tersedia. Uji putus koneksi setelah pengiriman, restart setelah burn, respons Circle kosong, serta pesan terlambat. Setiap kasus harus kembali ke status yang dapat dijelaskan atau menunggu peninjauan.

**4. Rekonsiliasi berbasis transaksi.** Cocokkan setiap pengiriman Stellar dengan pesan CCTP dan bukti penerimaan USDC pada wallet Base yang dituju. Impor mutasi USDC wallet tersebut dengan akses baca-saja. Bedakan transaksi terkonfirmasi dari klasifikasi bisnisnya. Pemilik mengidentifikasi pembayaran vendor dan mengonfirmasi biaya atau pengembalian. Setiap bukti hanya boleh masuk satu kali dalam total kumulatif. Jika data terputus atau ada transaksi asing, tampilkan bagian yang belum cocok dan cegah persetujuan otomatis atas selisih.

**5. Riwayat dan persetujuan yang tahan restart.** Untuk pilot satu mesin, gunakan SQLite untuk jurnal transaksi, kursor sinkronisasi dan permintaan signer. Pisahkan penyimpanan rahasia dari jurnal. Migrasikan data lama dengan cadangan dan uji pemulihan sebelum beralih. Beri setiap permintaan ID, waktu kedaluwarsa, dan status. Uji dua tab bersamaan tanpa permintaan tertimpa. Pembekuan darurat harus tetap tersedia. Jalankan sinkronisasi di latar belakang karena [RPC Stellar memiliki batas retensi](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getEvents) dan [riwayat aplikasi](../backend/src/history.ts) sekarang hanya menyimpan 1.000 entri terakhir.

**6. Operasi saat dashboard ditutup.** Pisahkan pemantauan transfer tidak dikenal dari panggilan AI yang dapat memakan waktu satu menit. Periksa ulang kebijakan dan saldo sebelum pengiriman. Tambahkan peringatan server untuk pengiriman macet, batas hampir habis, pembekuan dan hilangnya kuotasi. Uji dengan tab tertutup. Gunakan pemantau terpisah untuk mendeteksi server mati. Bila waktu terbatas, dahulukan pencatatan, pemulihan dan kendali pemilik. Tunda kanal tambahan dan perluasan AI.

## Keputusan setelah pilot

- **Jika kebutuhan terbukti**, uji langganan tetap per treasury untuk pelaporan, peringatan dan dukungan operasional. Ukur menit kerja per siklus, intervensi per pengisian, keterlambatan pembayaran dan biaya dukungan. Bandingkan tugas dengan volume serupa. Kesediaan membayar perlu bukti komitmen dari pemegang anggaran.
- **Jika rute Stellar–Base jarang dipakai**, cari rute yang benar-benar muncul pada transaksi terakhir calon pengguna. Uji minat melalui simulasi sebelum membuat konektor. Jika mereka hanya butuh pelaporan, uji produk baca-saja.
- **Jika banyak saldo menganggur di Base**, uji transfer balik yang dimulai pemilik dari wallet Base. Tentukan ambang atas agar dana tidak bolak-balik. Gunakan [panduan Circle untuk tujuan Stellar](https://developers.circle.com/cctp/references/stellar), verifikasi penerimaan sebelum pencatatan, dan pertahankan persetujuan pemilik.
- **Jika pekerjaan harus dibagi**, mulai dari laporan baca-saja dan usulan tindakan. Sebelum membuka akses jaringan, tambahkan autentikasi, pembatasan peran dan jejak persetujuan. Persetujuan beberapa penanda tangan di kontrak memerlukan desain dan pengujian tersendiri.
- **Jika ingin memakai dana nyata**, lakukan evaluasi rilis terpisah. Tinjau audit independen dan perbaikan, pemulihan kunci, prosedur pembekuan saat server gagal, kecocokan build dengan artefak yang dirilis, dan kesiapan operasional. Pilot tetap di simulasi atau testnet sesuai [status deployment](deployment.md).
