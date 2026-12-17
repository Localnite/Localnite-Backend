# LawinServerV2
### LawinServer V2 is a fortnite backend written in Node.js that features an account system and xmpp.

## Features
### LawinServer V2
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
### XMPP Features
- Parties (builds 3.5 to 14.50).
- Chat (whispering, global chat, party chat).
- Friends.
### NOTE: LawinServerV2 does not support Save the World.

## Hosting for others
You are allowed to host for others, however please credit me and don't remove my credits from `responses/contentpages.json`.

## How to host LawinServerV2
1) Install [NodeJS](https://nodejs.org/en/) and [MongoDB](https://www.mongodb.com/try/download/community).
2) Download and Extract LawinServerV2 to a safe location.
3) Run "install_packages.bat" to install all the required modules.
4) Copy Config/config.example.json to Config/config.json and fill it in (config.json is not tracked by git). Sign up on the account settings page is off until you set accounts.AllowSignUp to true.
5) Start the backend and create your account on the account settings page (`/account/settings`).
6) Run "start.bat", if there is no errors, it should work.
7) Use something to redirect the Fortnite servers to localhost:8080 (Which could be fiddler, ssl bypass that redirects servers, etc...)
8) When Fortnite launches and is connected to the backend, enter your email and password (or launch with an exchange code) then press login. It should let you in and everything should be working fine.
