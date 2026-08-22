package com.e2e.focusstealer;

import android.app.Activity;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

/** Requests music focus on launch, holds it 6s, then abandons it. */
public class Stealer extends Activity {
  private AudioFocusRequest request;

  private final AudioManager.OnAudioFocusChangeListener listener = change -> {};

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    AudioManager am = getSystemService(AudioManager.class);
    request = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(
            new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build())
        .setOnAudioFocusChangeListener(listener)
        .build();
    am.requestAudioFocus(request);
    new Handler(Looper.getMainLooper()).postDelayed(() -> {
      am.abandonAudioFocusRequest(request);
      finish();
    }, 6000);
  }
}
