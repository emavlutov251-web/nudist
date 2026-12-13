package ru.nudist.app;

import android.content.Context;
import android.content.SharedPreferences;

import java.security.KeyStore;
import java.util.Base64;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Ключ сеанса на телефоне — только в зашифрованном виде.
 *
 * Раньше pushToken лежал в обычных SharedPreferences: файл настроек читается с диска (root, полный доступ
 * к данным приложения, копия через бэкап) — и ключ сеанса оказывался на виду. Теперь значение шифруется
 * ключом AES-256, который создаётся внутри системного Android Keystore и оттуда не выгружается: без этого
 * телефона файл настроек бесполезен.
 *
 * Своими руками, а не готовой библиотекой, потому что APK собирается голым javac без Gradle: каждая внешняя
 * библиотека — это ещё один архив в сборке. AES-GCM и Keystore есть в самом Android с API 23, а у нас minSdk 26.
 *
 * Что где лежит:
 *   • pushToken — шифротекст вида v1:<iv>:<данные> (iv — случайный на каждую запись, GCM — с проверкой целостности);
 *   • отпечатки сертификатов (pin:…) — открытым текстом: это не секрет, их и так видно в каждом соединении.
 *
 * Старый токен из обычных SharedPreferences забирается при первом чтении и стирается — обновление
 * приложения не выкидывает из аккаунта.
 */
final class Secure {
    private static final String FILE = "nudist-secure", KEY = "pushToken", LEGACY = "nudist";
    private static final String ALIAS = "nudist_master";
    private static final String P = "AES/GCM/NoPadding";

    private Secure() { }

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    // ───── ключ шифрования в Keystore

    private static SecretKey master() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        java.security.Key k = ks.getKey(ALIAS, null);
        if (k instanceof SecretKey) return (SecretKey) k;
        KeyGenerator g = KeyGenerator.getInstance("AES", "AndroidKeyStore");
        g.init(new android.security.keystore.KeyGenParameterSpec.Builder(ALIAS, android.security.keystore.KeyProperties.PURPOSE_ENCRYPT | android.security.keystore.KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)      // iv — только случайный, повтор запрещён
                .build());
        return g.generateKey();
    }

    static String seal(String plain) throws Exception {
        Cipher c = Cipher.getInstance(P);
        c.init(Cipher.ENCRYPT_MODE, master());
        byte[] iv = c.getIV(), ct = c.doFinal(plain.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        Base64.Encoder b = Base64.getEncoder();
        return "v1:" + b.encodeToString(iv) + ":" + b.encodeToString(ct);
    }

    static String unseal(String sealed) throws Exception {
        if (sealed == null || !sealed.startsWith("v1:")) return null;
        String[] p = sealed.split(":", 3);
        if (p.length != 3) return null;
        Base64.Decoder b = Base64.getDecoder();
        Cipher c = Cipher.getInstance(P);
        c.init(Cipher.DECRYPT_MODE, master(), new GCMParameterSpec(128, b.decode(p[1])));
        return new String(c.doFinal(b.decode(p[2])), java.nio.charset.StandardCharsets.UTF_8);
    }

    // ───── токен сеанса

    /** Ключ сеанса или null. */
    static String token(Context c) {
        SharedPreferences p = prefs(c);
        try {
            String sealed = p.getString(KEY, null);
            String t = sealed == null ? null : unseal(sealed);
            if (t != null) return t.length() < 8 ? null : t;
        } catch (Throwable e) {
            // Ключ в Keystore сброшен (например, сбросили телефон) или данные попорчены — входа нет.
            try { p.edit().remove(KEY).apply(); } catch (Throwable e2) { /* уже всё равно */ }
        }
        // Первый запуск после обновления: старый токен лежал открытым текстом. Забираем и стираем.
        try {
            SharedPreferences old = c.getSharedPreferences(LEGACY, Context.MODE_PRIVATE);
            String legacy = old.getString(KEY, null);
            if (legacy != null) {
                old.edit().remove(KEY).apply();
                if (legacy.length() >= 8) { setToken(c, legacy); return legacy; }
            }
        } catch (Throwable e) { /* нет старого — и хорошо */ }
        return null;
    }

    static void setToken(Context c, String token) {
        SharedPreferences p = prefs(c);
        try {
            if (token == null || token.length() < 8) p.edit().remove(KEY).apply();
            else p.edit().putString(KEY, seal(token)).apply();
        } catch (Throwable e) {
            // Зашифровать не вышло — открытым текстом не пишем ни при каких условиях: лучше войти заново.
            try { p.edit().remove(KEY).apply(); } catch (Throwable e2) { /* нечего чистить */ }
        }
    }

    static void clear(Context c) {
        setToken(c, null);
    }

    // ───── отпечатки сертификатов (не секрет, шифровать не нужно)

    static String pin(Context c, String name) {
        try {
            return prefs(c).getString(name, null);
        } catch (Throwable e) {
            return null;
        }
    }

    static void setPin(Context c, String name, String b64) {
        try {
            prefs(c).edit().putString(name, b64).apply();
        } catch (Throwable e) { /* останется без закрепления */ }
    }

    /** Несколько отпечатков за один раз: переезд между адресами не должен их терять. */
    static void setPins(Context c, java.util.Map<String, String> all) {
        if (all == null) return;
        try {
            SharedPreferences.Editor e = prefs(c).edit();
            for (java.util.Map.Entry<String, String> en : all.entrySet()) if (en.getKey() != null && en.getValue() != null) e.putString(en.getKey(), en.getValue());
            e.apply();
        } catch (Throwable t) { /* нечего хранить */ }
    }

    /** Отпечаток ещё не известен (первый вход), а ключ уже пришёл из старого хранилища — дождёмся отпечатка. */
    static boolean pending(Context c) {
        try {
            return prefs(c).getBoolean("tokPending", false);
        } catch (Throwable e) {
            return false;
        }
    }

    static void setPending(Context c, boolean on) {
        try {
            prefs(c).edit().putBoolean("tokPending", on).apply();
        } catch (Throwable e) { /* пусть будет как было */ }
    }

    /** Совпадают ли два отпечатка (оба в base64). */
    static boolean samePin(String a, String b) {
        if (a == null || b == null) return false;
        try {
            byte[] x = Base64.getDecoder().decode(a), y = Base64.getDecoder().decode(b);
            if (x.length != y.length) return false;
            int diff = 0;
            for (int i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
            return diff == 0;
        } catch (Throwable e) {
            return false;
        }
    }

    /** Проверка «это тот же сертификат?» для отпечатка в base64. */
    static boolean samePin(String b64, java.security.cert.X509Certificate cert) {
        if (b64 == null || cert == null) return true;      // нечего сверять — обычная проверка TLS
        try {
            byte[] want = Base64.getDecoder().decode(b64);
            byte[] got = java.security.MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
            if (want.length != got.length) return false;
            int diff = 0;
            for (int i = 0; i < want.length; i++) diff |= want[i] ^ got[i];
            return diff == 0;      // сравнение без «раннего выхода»: время ответа не выдаёт, где различие
        } catch (Throwable e) {
            return false;          // сомневаемся — не пускаем
        }
    }

    static String digest(java.security.cert.X509Certificate cert) {
        try {
            return Base64.getEncoder().encodeToString(java.security.MessageDigest.getInstance("SHA-256").digest(cert.getEncoded()));
        } catch (Throwable e) {
            return null;
        }
    }
}
