package com.wmaxwellll.evmautodesk

import android.app.Activity
import android.os.Bundle
import android.widget.TextView
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val view = TextView(this).apply {
            text = "EVM Auto Desk — Connecting..."
            textSize = 18f
            setPadding(48, 96, 48, 48)
        }
        setContentView(view)

        thread {
            val result = try {
                val conn = URL("http://127.0.0.1:8787/status").openConnection() as HttpURLConnection
                conn.connectTimeout = 3000
                conn.readTimeout = 3000
                conn.inputStream.bufferedReader().use { it.readText() }
            } catch (e: Exception) {
                "Status unavailable: ${e.message}"
            }
            runOnUiThread { view.text = result }
        }
    }
}
