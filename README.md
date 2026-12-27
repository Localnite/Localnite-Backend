# Localnite-Backend
### Localnite-Backend is a fork of LawinServerV2, a Fortnite Backend.

## Features
### Localnite-Backend
* CloudStorage and ClientSettings (Settings Saving).
* Locker:
    + Changing items.
    + Changing banner icon and banner color.
    + Changing item edit styles.
    + Favoriting items.
    + Marking items as seen.
* Friends:
    + Adding friends.
    + Accepting friend requests.
    + Removing friends.
    + Blocking friends.
    + Setting nicknames.
    + Removing nicknames.
* Item Shop:
    + Customizable Item Shop.
    + Purchasing items from the Item Shop.
    + Gifting items to your friends.
* Save the World Support
* Automatic Server Starting (localnite-launcher integration)
* Invite keys
* Easy setup and configuration
* Mobile support
* Xbox support
* Voice Chat (FortVoice)
* Admin and settings web UI
    + Account management and moderation
    + Online and peak CCU tracking
    + Timeline event configuration
    + Seasonal event configuration
    + Snow level configuration
    + Aim assist configuration (touch only currently)

### XMPP Features
- Parties (builds 3.5 to 14.50).
- Chat (whispering, global chat, party chat).
- Friends.

## How to host Localnite-Backend
1) Install [NodeJS](https://nodejs.org/en/) and [MongoDB](https://www.mongodb.com/try/download/community).
2) Download and Extract Localnite-Backend to a safe location.
3) Run "install_packages.bat" or "npm install" to install all the required modules.
4) Copy Config/config.example.json to Config/config.json and fill it in (config.json is not tracked by git). Sign up on the account settings page is off until you set accounts.AllowSignUp to true.
5) Start the backend and start setup by accessing localhost:5000 (or whatever you have it hosting at).
7) Use something to redirect the Fortnite servers to your ip and port/domain (Which could be fiddler, ssl bypass that redirects servers, etc...)
8) When Fortnite launches and is connected to the backend, enter your email and password (or launch with an exchange code) then press login. It should let you in and everything should be working fine.
