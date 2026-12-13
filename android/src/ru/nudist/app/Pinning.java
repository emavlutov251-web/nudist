package ru.nudist.app;

import android.content.Context;

import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * Закрепление сертификата сервера (SSL-pinning) — чтобы подмена https «посредником» не давала доступ к переписке.
 *
 * Обычная проверка https спасает от чужого сертификата, но не от того, у кого в телефоне стоит свой
 * доверенный корневой сертификат: тогда перехват выглядит как нормальный https. Закрепление сравнивает
 * сертификат с тем, что запомнили при первом подключении (TOFU — trust on first use: доверяем первому).
 *
 * Если сертификат сервера сменился (например, переустановили Caddy на новом хостинге), приложение
 * скажет «сертификат сервера изменился» и предложит «Сменить сервер» — повторный выбор того же адреса
 * и есть подтверждение нового сертификата. Молча обновлять отпечаток нельзя: это и был бы обход.
 *
 * Для http-подключения в домашней сети (192.168.x.x) закрепления нет — TLS там нет вовсе.
 */
final class Pinning {
    /** Сколько сертификатов помним: сервер и, на время переезда, прежний адрес. */
    private static final int MAX_HOSTS = 6;

    private Pinning() { }

    private static String key(String host) {
        return "pin:" + host.toLowerCase();
    }

    /**
     * Фабрика сокетов для одного адреса: системная проверка цепочки как обычно, плюс сверка с отпечатком.
     * Возвращает null, если закрепить нечего (http или внутренний адрес).
     */
    static SSLSocketFactory factory(final Context c, final String host) {
        if (c == null || host == null || host.length() == 0) return null;
        try {
            X509TrustManager base = platform();
            final X509TrustManager wrapped = new X509TrustManager() {
                @Override public void checkClientTrusted(X509Certificate[] chain, String auth) throws CertificateException { base.checkClientTrusted(chain, auth); }

                @Override public void checkServerTrusted(X509Certificate[] chain, String auth) throws CertificateException {
                    base.checkServerTrusted(chain, auth);       // сначала обычная проверка: срок, имя, цепочка
                    if (chain == null || chain.length == 0) throw new CertificateException("Сервер не прислал сертификат");
                    if (!Secure.samePin(Secure.pin(c, key(host)), chain[0]))
                        throw new CertificateException("Сертификат сервера изменился. Если вы сменили сервер — выберите адрес заново.");
                }

                @Override public X509Certificate[] getAcceptedIssuers() { return base.getAcceptedIssuers(); }
            };
            SSLContext ctx = SSLContext.getInstance("TLS");
            ctx.init(null, new TrustManager[]{wrapped}, new java.security.SecureRandom());
            return ctx.getSocketFactory();
        } catch (Throwable e) {
            return null;
        }
    }

    /** Запомнить сертификат, если для этого адреса отпечатка ещё нет (первое подключение). */
    static void remember(Context c, String url) {
        try {
            if (url == null || !url.toLowerCase().startsWith("https://")) return;
            String host = android.net.Uri.parse(url).getHost();
            if (host == null || host.length() == 0) return;
            String k = key(host);
            if (Secure.pin(c, k) != null) return;
            String b64 = null;
            java.net.URLConnection raw = new java.net.URL(url).openConnection();
            if (raw instanceof HttpsURLConnection) {
                HttpsURLConnection h = (HttpsURLConnection) raw;
                h.setSSLSocketFactory(factory(c, host));      // если отпечаток уже есть — сверяем, иначе молчит
                h.setConnectTimeout(8000);
                h.setReadTimeout(8000);
                h.setUseCaches(false);
                h.connect();
                java.security.cert.Certificate[] certs = h.getServerCertificates();
                if (certs != null && certs.length > 0 && certs[0] instanceof X509Certificate) b64 = Secure.digest((X509Certificate) certs[0]);
                h.disconnect();
            }
            if (b64 != null) Secure.setPin(c, k, b64);
        } catch (Throwable e) {
            // сеть недоступна — запомним при следующем удачном подключении
        }
    }

    /** Прежние отпечатки лишними не бывают, но и копиться им незачем. */
    static void prune(Context c) {
        try {
            android.content.SharedPreferences p = Secure.prefs(c);
            if (p == null) return;
            java.util.List<String> keys = new java.util.ArrayList<>(p.getAll().keySet());
            java.util.List<String> P = new java.util.ArrayList<>();
            for (String k : keys) if (k.startsWith("pin:")) P.add(k);
            while (P.size() > MAX_HOSTS) p.edit().remove(P.remove(0)).apply();
        } catch (Throwable e) { /* нечего чистить */ }
    }

    private static X509TrustManager platform() throws Exception {
        javax.net.ssl.TrustManagerFactory f = javax.net.ssl.TrustManagerFactory.getInstance(javax.net.ssl.TrustManagerFactory.getDefaultAlgorithm());
        f.init((java.security.KeyStore) null);
        for (TrustManager m : f.getTrustManagers()) if (m instanceof X509TrustManager) return (X509TrustManager) m;
        throw new IllegalStateException("Нет системного X509TrustManager");
    }
}
