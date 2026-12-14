package com.example.rmspanel

import android.content.Context
import android.util.Base64
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

/**
 * Пароль настроек панели. Задаётся администратором при первом входе, хранится только хеш с солью.
 * После пяти ошибок вход блокируется на минуту.
 */
class SettingsLock(context: Context) {
    private val prefs = context.getSharedPreferences("settings_lock", Context.MODE_PRIVATE)

    fun isSet(): Boolean = prefs.contains("hash")

    fun set(password: String) {
        val salt = ByteArray(16).also { SecureRandom().nextBytes(it) }
        prefs.edit()
            .putString("salt", Base64.encodeToString(salt, Base64.NO_WRAP))
            .putString("hash", Base64.encodeToString(hash(password, salt), Base64.NO_WRAP))
            .putInt("errors", 0)
            .commit()
    }

    /** null — пароль верный, иначе текст ошибки */
    fun check(password: String): String? {
        val now = System.currentTimeMillis()
        val wait = prefs.getLong("locked_until", 0) - now
        if (wait in 1..LOCK_MS) return "Слишком много ошибок. Подождите ${wait / 1000 + 1} с"

        val salt = Base64.decode(prefs.getString("salt", ""), Base64.NO_WRAP)
        val expected = Base64.decode(prefs.getString("hash", ""), Base64.NO_WRAP)
        if (MessageDigest.isEqual(expected, hash(password, salt))) {
            prefs.edit().putInt("errors", 0).commit()
            return null
        }
        val errors = prefs.getInt("errors", 0) + 1
        prefs.edit()
            .putInt("errors", errors % MAX_ERRORS)
            .putLong("locked_until", if (errors >= MAX_ERRORS) now + LOCK_MS else 0)
            .commit()
        return "Неверный пароль"
    }

    private fun hash(password: String, salt: ByteArray): ByteArray =
        SecretKeyFactory.getInstance("PBKDF2WithHmacSHA1")
            .generateSecret(PBEKeySpec(password.toCharArray(), salt, 60_000, 256)).encoded

    companion object {
        const val MIN_LENGTH = 6
        private const val MAX_ERRORS = 5
        private const val LOCK_MS = 60_000L
    }
}
