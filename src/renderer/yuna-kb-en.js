'use strict';
// Встроенные статьи подсказок Юны по-английски. Грузится после yuna-kb.js и подменяет
// заголовки и тексты по id, только если язык интерфейса английский.
// Статьи студии с сервера не переводятся: их пишут основатели.

const KB_SECTIONS_EN = {
  start: 'Getting started',
  home: 'Home',
  chat: 'Chat',
  projects: 'Projects',
  assistant: 'Assistant',
  contrib: 'Contribution',
  materials: 'Materials',
  bugs: 'Bugs',
  tools: 'Tools and browser',
  focus: 'Focus and music',
  profile: 'Profile and settings',
  admin: 'For founders',
};

const KB_BUILTIN_EN = {
  'start-map': {
    title: 'Where things are',
    body: `On the left is a narrow panel with sections. At the top is the title bar: section name, the "Today" button and the player.

- Home: the studio idea graph and the team feed. The "Focus" and "Yuna" buttons are here too.
- Chat: team rooms and direct messages.
- Projects: your own sets of text files, they can be run as a website.
- Assistant: chats with models for different tasks.
- Contribution: reports with screenshots, points, referral links, reminders.
- Materials: studio video, music and photos, a shared folder for your own files.
- Bugs: found a bug in the app or on the site, write here.
- Browser: a separate window with tabs, the studio site and channel.
- Tools: forge editors (graphics, sound, editing and others).
- Profile and Settings (bottom left): name and avatar, theme and how the app works, AI models on this computer.

If you forgot something, press F1 or the "Yuna" button on Home and search by a word.`,
  },
  'start-first': {
    title: 'First day at the studio',
    body: `The minimum to start working:

- Fill in your profile: the name the team sees, avatar and color. Profile, "Save" button.
- Say hello in Chat, the "Workspace" room.
- Look at Home: graph branches hold ideas and tasks, each card has its own discussion.
- Open Contribution and read how to submit reports: they earn points.
- Pick a theme for your mood: Settings, "App" tab, "App theme".

Yuna can give a short tutorial: twelve steps, about five minutes. Each step counts only when you do it yourself. To start: the "Yuna" button on Home, "Tutorial" tab.`,
  },
  'start-today': {
    title: 'The "Today" screen',
    body: `On the first visit of the day the "Today" screen opens: reminders, unread, reports in review and team points for the week.

Close it with the "Get to work" button. Open it again: the "Today" button in the title bar. If it gets in the way, uncheck "Show on the first visit of the day".`,
  },
  'start-rules': {
    title: 'Team rules',
    body: `The studio rules are shown on first sign-in and after each new version. Until they are accepted, the app does not let you go further. A list of changes is shown above a new version.

You can reread the rules in Profile. Ask the founders about them in direct messages.`,
  },
  'home-graph': {
    title: 'Idea graph',
    body: `Home is the studio graph. Branches: ideas, ads, materials and others, the founders set the names.

- Hover over a branch: a tooltip with its description appears.
- A click opens the branch's list of cards.
- A card is a topic: title, text and a shared discussion.
- Any member can add a card, the "Add card" button in the branch list. The author and admins can edit and delete it.

When a topic gets a new message, its branch sparks. The circles around the center of the graph show who is online.`,
  },
  'home-feed': {
    title: 'Team feed',
    body: `On the left of Home is the feed: who did what in two weeks. Confirmed reports, bugs, accepted ideas, link clicks, new topics and members. Only points are shown, no money.

The feed can be collapsed with the "hide" button, leaving a "Team feed" tab. The "Focus" and "Yuna" buttons are next to the feed.`,
  },
  'home-topic': {
    title: 'How to discuss in a topic',
    body: `Open a card: the discussion field is at the bottom, like in chat. All members see the messages.

You can send a project snapshot to a topic: the "Project" button in the discussion or "Share" in Projects. Others will open it, run it and can take a copy.

The number on the "Home" button on the left: how many unread messages there are across all topics.`,
  },
  'chat-rooms': {
    title: 'Rooms and direct messages',
    body: `## Rooms
- Workspace: everything work-related.
- Free topics: everything else.
- Sub-chats: "+" next to a room. Anyone can create one, only a founder can delete it, along with messages and images.

## People
Below the rooms is the member list. Clicking a person opens a direct conversation. Green dot: online.

You can edit or delete your own message. Links from chat open in the built-in browser.`,
  },
  'chat-images': {
    title: 'Images in chat',
    body: `Attach an image with the button, paste it with Ctrl+V or drag it into the input field. Up to 6 per message, the app compresses them itself.

Public rooms are text only, images work in sub-chats, direct messages and topics.

A click opens an image full screen, arrows flip through them.`,
  },
  'chat-notify': {
    title: 'Notifications',
    body: `When the window is minimized or not focused, a Windows notification comes for new messages. To turn it off: Settings, "App" tab, "Notifications".

During focus with "Do not disturb" checked there are no notifications or sounds.`,
  },
  'proj-basics': {
    title: 'What a project is',
    body: `A project is a personal set of text files: html, css, js, json, md, txt, svg. Images and sound do not go here, Materials is for them.

- "New project" on the left. The "Site" template creates index.html, style.css and script.js right away, already linked.
- Double-clicking an empty spot on the field creates a file. Folders with a slash, for example css/style.css.
- A link: the "Link files" button on the field and a click on two files, or Shift and drag from file to file. Linked files go to chat together with the selected one. Only you see links and descriptions.
- "?" in the corner of the field: a short help. "Show all" brings all files back on screen.
- The editor is on the right: text saves itself after a couple of seconds, Ctrl+S right away, Tab inserts two spaces. A colored dot on a file: there are unsaved changes. Drag the editor's left edge to change its width, "Expand" makes it full width.
- Rename or delete a project: the "..." button in the header.

Everyone has the "Черновики" (drafts) project: code pieces from the assistant land there with the "to drafts" button.`,
  },
  'proj-run': {
    title: 'Running and the console',
    body: `"Run" opens the project as a website in a separate window, starting from index.html (that file has a "start" badge on the field). CSS, JS modules and loading your own json work.

The run window is closed off from the computer's files, the app and the studio server. Internet is off by default, it is turned on with the "Internet: off" button in the project header. F5 restarts, F12 opens developer tools.

The run console shows console.log, errors and blocked requests. "Errors to chat" sends them to the assistant along with the open file.`,
  },
  'proj-share': {
    title: 'Sharing a project',
    body: `The "Share" button sends a project snapshot to a card on Home. A snapshot is the project as it is right now: your later edits will not appear in it.

Others open the snapshot, run it without internet and take a copy with the "Take a copy" button. In the copy you can change anything.`,
  },
  'ai-chats': {
    title: 'Chats with models',
    body: `Start a separate chat for each task: code, ads, texts. Each chat has its own model and its own setup (what the model should remember about the task).

The answer is printed as it is generated, and it can be stopped. Under code blocks there are "copy", "to drafts" and "to project" buttons.

At the bottom you see how many tokens are left for today and roughly how many this request will use.`,
  },
  'ai-tokens': {
    title: 'How to spend fewer tokens',
    body: `- The model remembers the latest messages and folds the early part of the conversation into a summary. The summary is visible and can be edited.
- The "Compress" button folds the whole conversation into a short summary at once. After that each request is cheaper.
- If you attach files, the chat history does not go to the model: only the files and the question.
- New task: new chat. A long chat about everything at once eats the limit fastest.
- Skills (the button above the input field) add ready-made instructions, for example "No AI patterns".`,
  },
  'ai-files': {
    title: 'Project files to the assistant',
    body: `In Projects, the "To chat" button attaches the open file and its linked neighbors. Links and descriptions do not go to the model, only the files themselves.

This way the model sees the part of the project it needs, not the whole project.`,
  },
  'contrib-report': {
    title: 'How to submit a report',
    body: `A report is a post with screenshots. The "My reports" tab, "New report" button.

One attachment holds one of two things:
- A post: type, platform, release date, views for the first 7 days.
- Platform analytics for a period: from which day to which, views, how many long videos, shorts and posts came out.

A screenshot is added as a file, by dragging or with Ctrl+V. Links to videos are not needed. A post report is submitted from the 7th day after release.

A founder reviews the report, can correct the numbers, confirm it or reject it with a reason. Points appear after confirmation.`,
  },
  'contrib-points': {
    title: 'Points and shares',
    body: `Points come from confirmed reports, visual bugs and vulnerabilities, accepted ideas and referral link clicks.

The "Team" tab: points by day and month for everyone, shares for the month. A share is counted from the whole team's points for the month. The bonus pool is split by shares once the studio breaks even.

Only you and the founders see the "My money" table. Founders do not take part in points.

Exact weights and accrual rules are in the team rules and in studio articles, if the founders added them.`,
  },
  'contrib-links': {
    title: 'Referral links',
    body: `The "Links" tab: your personal links to the studio site and channel, "Copy" button.

One unique visitor per day per link is counted. Bots and messenger previews do not count. Clicks are shown by day.`,
  },
  'contrib-remind': {
    title: 'Reminders to yourself',
    body: `In Contribution you can set a reminder: in 2 days, a week, two weeks or on a date, with repeat.

The reminder pops up on sign-in and every half hour, as a system notification if the window is minimized. Due reminders show as a badge on the "Contribution" button.`,
  },
  'mat-basics': {
    title: 'How Materials work',
    body: `Materials are studio videos, music and photos by project. The files sit in cloud storage, not on the computer.

- Shared folder: one per studio, always first. Anyone can drop files there.
- Inside the shared folder, your own folders: the "+ Folder" tile. Uploads go to the open folder.
- "Материалы студии" in the shared folder: founders put files there, everyone sees them.
- Studio projects: only founders upload. They are visible to those the founder gave access.

Upload: drag files or the "Upload" button. Videos, music and photos can be watched and played right in the app, and downloaded to a folder of your choice.`,
  },
  'mat-folders': {
    title: 'Folders and renaming',
    body: `To move a file to another folder or rename it: the "Edit" button on the file, the "Folder" field (it suggests existing ones).

An empty folder can be deleted by whoever created it or a founder. Members do not upload to the "Материалы студии" folder.`,
  },
  'bugs-report': {
    title: 'How to report a bug',
    body: `The "Bugs" section, new ticket: title, description and up to 6 screenshots (with the button, Ctrl+V or drag). App version and system are added automatically.

A good description: what you did, what you expected, what happened. If it repeats, write the steps.

A founder replies in the same ticket and makes a decision: visual bug, vulnerability, not a bug or duplicate. Visual bugs and vulnerabilities go into the books and earn points. For a duplicate, whoever sent it first gets paid.`,
  },
  'tools-forge': {
    title: 'Forge tools',
    body: `Studio editors: graphics, sound, editing, pages, backgrounds and others. They are not in the installer, everyone downloads the ones they need with the "Download" button.

When a new tool version comes out, an "Update" button appears. One you do not need can be deleted.

If a tool asks for the camera or microphone, the app will ask for permission and can remember the answer. To change the decision: Settings, "App" tab, "Windows and graphics card", "Camera and microphone in tools".`,
  },
  'tools-browser': {
    title: 'Built-in browser',
    body: `The "Browser" button on the left opens a separate window with tabs. The start page has the studio site and channel, search and bookmarks.

- Your own bookmark: the "+" tile or the star in the address bar (Ctrl+D).
- Ctrl+T new tab, Ctrl+W close, Ctrl+Shift+T reopen a closed one, Ctrl+L address bar.
- While sound plays in the browser, studio music is paused.

Sites live separately from the studio: they have no access to your studio sign-in or to files. Camera, microphone and location are off for sites.`,
  },
  'focus-mode': {
    title: 'Focus mode',
    body: `The "Focus" button on Home, next to the feed. Instead of the graph, four blocks: Tools, Assistant, Projects, Browser. The blocks can be dragged, the order is remembered.

Timer: 25/5, 50/10, 90/15 minutes or no timer. When a block changes, there is a signal and a notification. During a break the window dims and shows a clock.

"Do not disturb": no message notifications and no interface sounds. Yuna stays quiet during focus.

To exit: the "Focus" button in the title bar, it also shows how much time is left.`,
  },
  'focus-music': {
    title: 'Player and radio',
    body: `The player in the title bar: play, next track, title. Clicking the title opens a panel: source and volume.

- Studio: studio music, no repeats. Tracks are saved to disk and then play without internet.
- My folder: your mp3, ogg, m4a, wav, flac.
- Radio: the "Find" tab searches stations in an open catalog, a station can be saved to "My stations". You can add your own stream link too.
- Background sounds: rain, wind, sea, fireplace, noise.

Keyboard media keys work.`,
  },
  'prof-look': {
    title: 'Profile and appearance',
    body: `Profile (the avatar button at the bottom left): name in chat, avatar and color, password, recovery email, rules. The "Save" button under the avatar.

Settings (the gear button), "App" tab: app theme for all sections, home picture (by season or any from the list) and its particles, animations, scale from 90 to 125%, notifications, music and sounds, windows and graphics card, camera and microphone for tools, language.

"AI models" tab: voice helper, pictures, Analyst and voices for reading aloud. Everything runs on this computer and is downloaded only if you want it.`,
  },
  'prof-yuna': {
    title: 'Yuna: what she remembers',
    body: `Yuna shows up on Home every 15-20 minutes, never during focus. She points out unread things and chats sometimes.

She remembers: what to call you, visits, minutes in sections, day streak, focus sessions, the finished tutorial. She never remembers: the browser, texts of chats, the assistant and reports, who you message, file names.

The memory is stored on the server, encrypted with your password: neither the server nor the founders can read it.

Settings: "App" tab, the "Yuna" card: how often, how she looks, name, "Forget everything". Any chat topic can be turned off with the "don't remind me about this" button.`,
  },
  'prof-privacy': {
    title: 'Privacy',
    body: `What is stored on the server, in the cloud and on the computer, who gets data and how to delete it: Settings, "App" tab, "Language and server" card, "Privacy". Font and library licenses are there too.

Do not tell anyone your studio password, not even the founders: they do not need it. If you forgot it, use "Forgot password?" on the sign-in screen (needs a confirmed email in Profile) or ask a founder for a reset code.`,
  },
  'admin-kb': {
    title: 'Your own articles in the tips',
    body: `Founders can add studio articles: work rules, processes, agreements. The "+ Article" button in Yuna's tips.

The section can be picked from the list or typed in, for example "Processes" or "Ads". All members see studio articles, they are marked with the word "studio" and are searched together with the built-in ones.

Markup: an empty line between paragraphs, "## " at the start of a line for a subheading, "- " for a list item.`,
  },
  'admin-people': {
    title: 'People and access',
    body: `The "Admin" section: invites, password reset by code, blocking, deletion. Only a founder changes roles and invites admins.

The "Projects in materials" column: who can see studio projects in Materials. New members start with it closed.`,
  },
};

if (LANG === 'en') {
  for (const s of KB_SECTIONS) if (KB_SECTIONS_EN[s[0]]) s[1] = KB_SECTIONS_EN[s[0]];
  for (const a of KB_BUILTIN) if (KB_BUILTIN_EN[a.id]) Object.assign(a, KB_BUILTIN_EN[a.id]);
}
