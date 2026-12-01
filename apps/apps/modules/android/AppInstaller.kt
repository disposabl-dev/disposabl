package exact.app

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import dev.exact.canvas.ExactModule
import dev.exact.canvas.ExactReply
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * Native Android APK downloader and installer for Disposabl-built apps.
 * Downloads signed APKs directly over HTTPS, checks installed version codes for
 * one-tap Install / Update / Open states, and commits via Android's PackageInstaller.
 */
class Module : ExactModule() {
    private val executor = Executors.newSingleThreadExecutor()
    private val lock = Any()
    private val prefs by lazy {
        context.application.getSharedPreferences("disposabl_android_installer", Context.MODE_PRIVATE)
    }

    private var activeSlug: String = ""
    private var activePackageId: String = ""
    private var activeBuildNumber: Int = 0
    private var phase: String = "idle" // idle | downloading | installing | needs-permission | installed | error
    private var downloadPercent: Int = 0
    private var lastError: String = ""
    private var receiverRegistered: Boolean = false

    private val installAction by lazy { "${context.application.packageName}.DISPOSABL_INSTALL_STATUS" }

    private val installReceiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
            val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
            when (status) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    @Suppress("DEPRECATION")
                    val confirm: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                    } else {
                        intent.getParcelableExtra(Intent.EXTRA_INTENT)
                    }
                    if (confirm != null) {
                        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        val host = context.activity ?: ctx
                        try {
                            host.startActivity(confirm)
                        } catch (e: Throwable) {
                            updateState(nextPhase = "error", nextError = "Could not open Android installer: ${e.message ?: "unknown error"}")
                        }
                    } else {
                        updateState(nextPhase = "error", nextError = "Android installer confirmation was unavailable.")
                    }
                }
                PackageInstaller.STATUS_SUCCESS -> {
                    val pkg: String
                    val build: Int
                    synchronized(lock) {
                        pkg = activePackageId
                        build = activeBuildNumber
                    }
                    if (pkg.isNotEmpty() && build > 0) {
                        prefs.edit().putInt("build:$pkg", build).apply()
                    }
                    updateState(nextPhase = "installed", nextPercent = 100, nextError = "")
                }
                PackageInstaller.STATUS_FAILURE_ABORTED -> {
                    updateState(nextPhase = "idle", nextPercent = 0, nextError = "")
                }
                else -> {
                    val message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                        ?: "Android could not install this APK."
                    updateState(nextPhase = "error", nextError = message)
                }
            }
        }
    }

    init {
        ensureReceiver()
    }

    private fun ensureReceiver() {
        synchronized(lock) {
            if (receiverRegistered) return
            val filter = IntentFilter(installAction)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.application.registerReceiver(installReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                @Suppress("UnspecifiedRegisterReceiverFlag")
                context.application.registerReceiver(installReceiver, filter)
            }
            receiverRegistered = true
        }
    }

    override fun destroy() {
        synchronized(lock) {
            if (receiverRegistered) {
                try {
                    context.application.unregisterReceiver(installReceiver)
                } catch (_: Throwable) {
                }
                receiverRegistered = false
            }
        }
        executor.shutdownNow()
    }

    override fun call(request: JSONObject): JSONObject {
        val op = request.optString("op", "")
        return when (op) {
            "android-status" -> statusPayload(
                slug = request.optString("slug", ""),
                packageId = request.optString("packageId", ""),
                latestBuild = request.optInt("buildNumber", 0),
            )
            "android-open" -> {
                val packageId = request.optString("packageId", "")
                val launched = openInstalledApp(packageId)
                JSONObject().put("ok", launched)
            }
            "android-permission" -> {
                openUnknownSourcesSettings()
                statusPayload(
                    slug = request.optString("slug", ""),
                    packageId = request.optString("packageId", ""),
                    latestBuild = request.optInt("buildNumber", 0),
                )
            }
            else -> JSONObject().put("supported", false)
        }
    }

    override fun later(request: JSONObject, reply: ExactReply) {
        val op = request.optString("op", "")
        if (op != "android-install") {
            reply.send(call(request))
            return
        }
        val slug = request.optString("slug", "")
        val packageId = request.optString("packageId", "")
        val url = request.optString("url", "")
        val buildNumber = request.optInt("buildNumber", 0)
        if (!url.startsWith("https://")) {
            reply.send(
                statusPayload(slug, packageId, buildNumber)
                    .put("phase", "error")
                    .put("error", "No APK download link is available for this app yet.")
            )
            return
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.application.packageManager.canRequestPackageInstalls()) {
            synchronized(lock) {
                activeSlug = slug
                activePackageId = packageId
                activeBuildNumber = buildNumber
                phase = "needs-permission"
                downloadPercent = 0
                lastError = ""
            }
            openUnknownSourcesSettings()
            context.changed("installer")
            reply.send(statusPayload(slug, packageId, buildNumber))
            return
        }
        synchronized(lock) {
            if (phase == "downloading" || phase == "installing") {
                reply.send(statusPayload(slug, packageId, buildNumber))
                return
            }
            activeSlug = slug
            activePackageId = packageId
            activeBuildNumber = buildNumber
            phase = "downloading"
            downloadPercent = 0
            lastError = ""
        }
        context.changed("installer")
        reply.send(statusPayload(slug, packageId, buildNumber))
        executor.execute { downloadAndInstall(url, packageId, buildNumber) }
    }

    private fun downloadAndInstall(downloadUrl: String, packageId: String, buildNumber: Int) {
        val apkFile = File(context.application.cacheDir, "disposabl-pending-install.apk")
        try {
            val connection = openFollowingRedirects(downloadUrl, 5)
            val total = connection.contentLengthLong
            var downloaded = 0L
            var lastReported = -1
            BufferedInputStream(connection.inputStream).use { input ->
                FileOutputStream(apkFile).use { output ->
                    val buffer = ByteArray(32 * 1024)
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        output.write(buffer, 0, read)
                        downloaded += read
                        if (total > 0) {
                            val pct = ((downloaded * 100L) / total).toInt().coerceIn(0, 99)
                            if (pct >= lastReported + 3 || pct == 99) {
                                lastReported = pct
                                updateState(nextPhase = "downloading", nextPercent = pct, nextError = "")
                            }
                        }
                    }
                    output.flush()
                }
            }
            connection.disconnect()
            if (downloaded < 4096) {
                throw IllegalStateException("Downloaded APK appears incomplete.")
            }
            updateState(nextPhase = "installing", nextPercent = 100, nextError = "")
            commitApk(apkFile, packageId)
        } catch (e: Throwable) {
            updateState(nextPhase = "error", nextPercent = 0, nextError = e.message ?: "Could not download or install the APK.")
        } finally {
            try {
                apkFile.delete()
            } catch (_: Throwable) {
            }
        }
    }

    private fun openFollowingRedirects(startUrl: String, maxRedirects: Int): HttpURLConnection {
        var current = startUrl
        for (hop in 0..maxRedirects) {
            val parsed = URL(current)
            if (!parsed.protocol.equals("https", ignoreCase = true)) {
                throw IllegalArgumentException("Only HTTPS APK downloads are allowed.")
            }
            val conn = (parsed.openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 15_000
                readTimeout = 60_000
                setRequestProperty("User-Agent", "Disposabl-Android/1.0")
            }
            val code = conn.responseCode
            if (code in 300..399) {
                val location = conn.getHeaderField("Location")
                conn.disconnect()
                if (location.isNullOrBlank()) throw IllegalStateException("APK download redirect had no target.")
                current = URL(parsed, location).toString()
                continue
            }
            if (code !in 200..299) {
                conn.disconnect()
                throw IllegalStateException("Download failed (HTTP $code).")
            }
            return conn
        }
        throw IllegalStateException("Too many redirects while downloading APK.")
    }

    private fun commitApk(apkFile: File, packageId: String) {
        ensureReceiver()
        val installer = context.application.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            if (packageId.isNotEmpty()) setAppPackageName(packageId)
            setSize(apkFile.length())
        }
        val sessionId = installer.createSession(params)
        installer.openSession(sessionId).use { session ->
            FileInputStream(apkFile).use { input ->
                session.openWrite("base.apk", 0, apkFile.length()).use { output ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        output.write(buffer, 0, read)
                    }
                    session.fsync(output)
                }
            }
            val intent = Intent(installAction).setPackage(context.application.packageName)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
            val pending = PendingIntent.getBroadcast(context.application, sessionId, intent, flags)
            session.commit(pending.intentSender)
        }
    }

    private fun openUnknownSourcesSettings() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val intent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.parse("package:${context.application.packageName}"),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        val host = context.activity ?: context.application
        try {
            host.startActivity(intent)
        } catch (_: Throwable) {
        }
    }

    private fun openInstalledApp(packageId: String): Boolean {
        if (packageId.isEmpty()) return false
        val launch = context.application.packageManager.getLaunchIntentForPackage(packageId) ?: return false
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return try {
            (context.activity ?: context.application).startActivity(launch)
            true
        } catch (_: Throwable) {
            false
        }
    }

    private fun installedVersionCode(packageId: String): Int {
        if (packageId.isEmpty()) return 0
        try {
            val pm = context.application.packageManager
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(packageId, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(packageId, 0)
            }
            val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
            if (code > 0) return code.toInt()
        } catch (_: Throwable) {
        }
        return prefs.getInt("build:$packageId", 0)
    }

    private fun updateState(nextPhase: String, nextPercent: Int? = null, nextError: String? = null) {
        synchronized(lock) {
            phase = nextPhase
            if (nextPercent != null) downloadPercent = nextPercent
            if (nextError != null) lastError = nextError
        }
        context.changed("installer")
    }

    private fun statusPayload(slug: String, packageId: String, latestBuild: Int): JSONObject {
        val installedBuild = installedVersionCode(packageId)
        val installed = installedBuild > 0
        val updateAvailable = installed && latestBuild > 0 && latestBuild > installedBuild
        val canInstall = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.application.packageManager.canRequestPackageInstalls()
        } else {
            true
        }
        val currentPhase: String
        val currentPercent: Int
        val currentError: String
        synchronized(lock) {
            val matches = slug.isEmpty() || activeSlug == slug
            currentPhase = if (matches) {
                if (phase == "needs-permission" && canInstall) "idle" else phase
            } else "idle"
            currentPercent = if (matches) downloadPercent else 0
            currentError = if (matches) lastError else ""
        }
        return JSONObject()
            .put("supported", true)
            .put("installed", installed)
            .put("installedBuild", installedBuild)
            .put("updateAvailable", updateAvailable)
            .put("canInstall", canInstall)
            .put("phase", currentPhase)
            .put("percent", currentPercent)
            .put("error", currentError)
    }
}
