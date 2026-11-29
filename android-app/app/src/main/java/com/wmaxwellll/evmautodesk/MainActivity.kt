package com.wmaxwellll.evmautodesk

import android.app.Activity
import android.os.Bundle
import android.widget.TextView

class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val view = TextView(this).apply {
            text = "EVM Auto Desk Online"
            textSize = 20f
            setPadding(48, 96, 48, 48)
        }
        setContentView(view)
    }
}
