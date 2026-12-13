# LocalBlind

A [BetterDiscord](https://betterdiscord.app/) plugin. It turns off other people's video on your screen only, for a set time or until you switch it back on.

It is the video twin of [LocalMute](../discord-local-mute): LocalMute hides messages and sound, LocalBlind hides the picture. Nothing is changed for anyone else.

## What it does

- **Per person, timed.** Right click a user, then `Turn video off (LocalBlind)`, then pick 5 minutes, 1 hour, 1 day and so on.
- **Switch back early.** While the timer runs, the same menu shows `Turn video back on (... left)`. Click it to end the timer at once.
- **Permanent.** `Keep video off in all calls` keeps that person's video off in every voice call, until you click `Stop keeping video off in all calls`.
- **Everyone in the call.** Right click the voice channel, then `Turn off all video in this call`, then pick a time. `Turn all video back on in this call` switches all of them back.
- **Chat note.** With the setting on, a short note goes to the open chat when a video is turned off or on, for example `<@123> your video is off on my screen for 15 minutes. (LocalBlind)`.
- **Copy fallback.** If the note cannot be sent, the same text opens in a window with a **Copy** button. Select or copy it and paste it yourself.
- **Timers survive a restart.** The list is saved, so a 1 day timer still ends correctly after you restart Discord.

## Settings

Plugin settings has one switch:

- **Write a note in chat** - on by default. Turn it off when you do not want any note sent.

## Install

1. Put `LocalBlind.plugin.js` in `%AppData%/BetterDiscord/plugins/`.
2. Open Discord, then Settings, then Plugins, and turn on **LocalBlind**.

## Debug

If a video does not hide:

1. Right click the person, then `LocalBlind: copy tile info`.
2. Click **Copy** in the window.
3. Send that text to me.

It holds the page layout of the call tile, which person each video was matched to, and the saved list. It holds no passwords or tokens.

For errors, open the Discord console with Ctrl+Shift+I, then the **Console** tab. Send the red lines that start with `LocalBlind`.

## Limits

- The picture is only hidden on your screen. The other person's camera stays on, and Discord still sends the video data.
- The video is hidden where Discord shows the person in the call, such as the voice channel tiles. The person is found by the tile that holds their avatar or name.
- The chat note is sent from your account, so other people see it. Send it only where you are allowed to. The switch turns it off.
- This is not tested against every Discord layout. If a tile does not hide, tell me which view it was.

## License

MIT. See [LICENSE](LICENSE).
