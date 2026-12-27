/* Coordinate Web Audio gestures, interruption recovery and scheduled bells. */
"use strict";
window.PresentationTimerSound = function ({
  bell, button, resumeButton, canAnnounceRecovery, announceRecovery, canResume, canRing, cancelPointer, notify,
}) {
  let audioNeedsGesture = false;
  let recoveryAnnounced = false;
  let audioUnlocks = 0;
  let bellFlashTimeout;
  let audioWarningShown = false;
  let audioEpoch = 0;
  let automaticBellHolds = 0;

  bell.onStateChange = (state) => {
    audioNeedsGesture = state !== "running";
    showAudioRecovery();
  };

  function showAudioRecovery() {
    const needed = audioNeedsGesture && canResume();
    const hidden = audioUnlocks > 0 || !needed;
    if (resumeButton.hidden !== hidden) resumeButton.hidden = hidden;
    // Ignore temporary states while starting audio or retrying an interruption.
    if (audioUnlocks || recoveryAnnounced === needed) return;
    // A later paint can announce a pending prompt once the timer is accessible.
    // Clear resolved prompts immediately, even while the page is hidden.
    if (needed && !canAnnounceRecovery()) return;
    recoveryAnnounced = needed;
    announceRecovery(needed);
  }

  async function enableBellSound() {
    // A new context starts suspended. Do not flash the recovery button while
    // Start, Resume or a direct bell press is already enabling audio.
    audioUnlocks++;
    showAudioRecovery();
    try {
      const ready = await bell.unlock();
      audioNeedsGesture = bell.context ? bell.context.state !== "running" : !ready;
      return ready;
    } finally {
      audioUnlocks--;
      showAudioRecovery();
    }
  }

  function soundBells(count = 1, automatic = false) {
    if (!canRing()) return;
    const epoch = audioEpoch;
    const unlocking = !automatic && bell.context?.state !== "running";
    if (unlocking) {
      audioUnlocks++;
      showAudioRecovery();
    }
    clearTimeout(bellFlashTimeout);
    button.classList.add("ringing");
    bellFlashTimeout = setTimeout(() => button.classList.remove("ringing"), 180 + (count - 1) * window.PresentationTimerBell.STRIKE_INTERVAL_SECONDS * 1000);
    bell.ring(count, { automatic }).then((played) => {
      if (!played && epoch === audioEpoch && automatic) {
        audioNeedsGesture = bell.context?.state !== "running";
        showAudioRecovery();
      }
      if (played && epoch === audioEpoch && !automatic) {
        audioNeedsGesture = Boolean(bell.context && bell.context.state !== "running");
        showAudioRecovery();
      }
      if (!played && epoch === audioEpoch && !audioWarningShown) {
        audioWarningShown = true;
        notify("Sound is unavailable. Check your browser’s audio settings.");
      }
    }).finally(() => {
      if (unlocking) audioUnlocks--;
      showAudioRecovery();
    });
  }

  function stopBells() {
    audioEpoch += 1;
    cancelPointer();
    bell.stop();
    clearTimeout(bellFlashTimeout);
    button.classList.remove("ringing");
  }

  async function withQuietBells(action) {
    // The cue tracker waits for authoritative timing during a command.
    automaticBellHolds += 1;
    stopBells();
    try { return await action(); }
    finally { automaticBellHolds -= 1; }
  }

  function checkContext() {
    audioNeedsGesture = bell.context?.state !== "running";
    showAudioRecovery();
  }

  return Object.freeze({
    showAudioRecovery, enableBellSound, soundBells, stopBells, withQuietBells,
    checkContext, get quiet() { return automaticBellHolds > 0; },
  });
};
