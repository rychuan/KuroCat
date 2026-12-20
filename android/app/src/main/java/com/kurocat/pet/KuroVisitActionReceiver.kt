package com.kurocat.pet

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class KuroVisitActionReceiver : BroadcastReceiver() {
    companion object {
        const val ACTION_ACCEPT_KNOCK = "com.kurocat.pet.VISIT_ACCEPT_KNOCK"
        const val ACTION_DECLINE_KNOCK = "com.kurocat.pet.VISIT_DECLINE_KNOCK"
        const val EXTRA_FROM_UID = "from_uid"
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        val fromUid = intent.getStringExtra(EXTRA_FROM_UID).orEmpty().trim()
        KuroVisitManager.init(context)
        when (action) {
            ACTION_ACCEPT_KNOCK -> {
                if (fromUid.isNotEmpty()) {
                    KuroVisitManager.replyKnock(context, fromUid, true)
                }
            }
            ACTION_DECLINE_KNOCK -> {
                if (fromUid.isNotEmpty()) {
                    KuroVisitManager.replyKnock(context, fromUid, false)
                }
            }
        }
    }
}
