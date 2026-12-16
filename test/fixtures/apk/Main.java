package io.itch.frametest;

public class Main extends android.app.Activity {
  @Override protected void onCreate(android.os.Bundle state) {
    super.onCreate(state);
    android.widget.TextView text = new android.widget.TextView(this);
    text.setText("itch-frame Android test\n" + android.os.Build.MODEL + ", Android " + android.os.Build.VERSION.RELEASE);
    text.setTextSize(40); text.setGravity(android.view.Gravity.CENTER); text.setBackgroundColor(0xff205040);
    setContentView(text);
    android.util.Log.i("ITCHFRAME", "running on " + android.os.Build.MODEL + " api " + android.os.Build.VERSION.SDK_INT);
  }
}
