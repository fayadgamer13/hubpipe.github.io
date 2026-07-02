        import { initializeApp } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-app.js";
        import { getAnalytics } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-analytics.js";
        import { getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, deleteUser, updateProfile } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-auth.js";

        const firebaseConfig = {
            apiKey: "AIzaSyB66qIHfSITp8FhmE_F5mvYlrZ2fetzLwk",
            authDomain: "hubpipe-84e1d.firebaseapp.com",
            projectId: "hubpipe-84e1d",
            storageBucket: "hubpipe-84e1d.firebasestorage.app",
            messagingSenderId: "216900174133",
            appId: "1:216900174133:web:a5dcc64db9d7cf676f0c7c",
            measurementId: "G-X6CMEXN4H0"
        };

        const app = initializeApp(firebaseConfig);
        const analytics = getAnalytics(app);
        const auth = getAuth(app);

        let drone = null;
        let room = null;
        window.currentUser = null;

        // Tracks mock databases locally
        window.activeRooms = [{ id: 'observable-general', name: 'general', type: 'group' }];
        window.currentRoomId = 'observable-general';
        window.friendsList = [];

        // Auth Handler
        window.handleAuth = function(event) {
            event.preventDefault();
            const email = document.getElementById('email').value;
            const password = document.getElementById('password').value;

            if (window.isSignUpMode) {
                createUserWithEmailAndPassword(auth, email, password)
                    .then((userCredential) => {
                        updateProfile(userCredential.user, {
                            displayName: email.split('@')[0],
                            photoURL: "https://api.dicebear.com/7.x/bottts/svg?seed=" + email.split('@')[0]
                        }).then(() => {
                            alert("Account created successfully! Now you can sign in.");
                            document.getElementById('switch-link').click();
                        });
                    })
                    .catch((err) => alert(err.message));
            } else {
                signInWithEmailAndPassword(auth, email, password)
                    .then((userCredential) => {
                        window.currentUser = {
                            uid: userCredential.user.uid,
                            name: userCredential.user.displayName || email.split('@')[0],
                            pfp: userCredential.user.photoURL || "https://api.dicebear.com/7.x/bottts/svg?seed=default"
                        };
                        
                        document.getElementById('auth-screen').style.display = 'none';
                        document.getElementById('chat-screen').style.display = 'flex';
                        
                        // Load Profile values
                        document.getElementById('profile-username-input').value = window.currentUser.name;
                        document.getElementById('profile-pfp-preview').src = window.currentUser.pfp;

                        initScaleDrone(window.currentUser.name);
                    })
                    .catch((err) => alert(err.message));
            }
        };

        // ScaleDrone Sync
        function initScaleDrone(username) {
            drone = new ScaleDrone('XIPWg3VjezdtvgAk', { data: { name: username } });

            drone.on('open', error => {
                if (error) return console.error(error);
                window.renderRoomsList();
                room = drone.subscribe(window.currentRoomId);
                setupRoomListeners(room);
            });
        }

        function setupRoomListeners(roomInstance) {
            roomInstance.on('data', (message, member) => {
                const messageContainer = document.getElementById('messages-log');
                const isMe = member.id === drone.clientId;
                const msgEl = document.createElement('div');
                msgEl.classList.add('message-row');
                if (isMe) msgEl.classList.add('me');

                msgEl.innerHTML = `
                    <div class="message-bubble">
                        <div class="msg-author">${member.authData.name}</div>
                        <div class="msg-text">${message}</div>
                    </div>
                `;
                messageContainer.appendChild(msgEl);
                messageContainer.scrollTop = messageContainer.scrollHeight; 
            });
        }

        window.switchRoom = function(roomId) {
            if (window.currentRoomId === roomId) return;
            document.getElementById('messages-log').innerHTML = '';
            if (room) room.unsubscribe();

            window.currentRoomId = roomId;
            window.renderRoomsList();
            
            const targetRoom = window.activeRooms.find(r => r.id === roomId);
            document.querySelector('.chat-header').innerText = (targetRoom.type === 'dm' ? '@ ' : '# ') + targetRoom.name;
            document.getElementById('message-input').placeholder = `Type a message to ${targetRoom.name}...`;

            room = drone.subscribe(roomId);
            setupRoomListeners(room);
        };

        window.renderRoomsList = function() {
            const listContainer = document.getElementById('rooms-list');
            listContainer.innerHTML = '';
            window.activeRooms.forEach(roomItem => {
                const item = document.createElement('div');
                item.classList.add('channel-item');
                if (roomItem.id === window.currentRoomId) item.classList.add('active');
                item.innerText = (roomItem.type === 'dm' ? '@ ' : '# ') + roomItem.name;
                item.onclick = () => window.switchRoom(roomItem.id);
                listContainer.appendChild(item);
            });
        };

        window.sendMessage = function(event) {
            event.preventDefault();
            const input = document.getElementById('message-input');
            const text = input.value.trim();
            if (text && room) {
                room.publish({ room: window.currentRoomId, message: text });
                input.value = '';
            }
        };

        window.createNewChat = function() {
            const inputVal = document.getElementById('modal-input').value.trim();
            if (!inputVal) return;
            let roomId = (window.currentModalTab === 'dm') ? 
                `observable-dm-${[window.currentUser.name, inputVal].sort().join('-')}` : 
                `observable-group-${inputVal.toLowerCase().replace(/\s+/g, '-')}`;

            if (!window.activeRooms.some(r => r.id === roomId)) {
                window.activeRooms.push({ id: roomId, name: inputVal, type: window.currentModalTab });
            }
            window.closeModal();
            window.switchRoom(roomId);
        };

        // Profile Actions
        window.saveProfileChanges = function() {
            const newName = document.getElementById('profile-username-input').value.trim();
            if(newName && auth.currentUser) {
                updateProfile(auth.currentUser, { displayName: newName }).then(() => {
                    window.currentUser.name = newName;
                    alert("Profile updated successfully!");
                }).catch(err => alert(err.message));
            }
        };

        // App Account Controls
        window.logOutApp = function() {
            signOut(auth).then(() => {
                location.reload();
            });
        };

        window.deleteAccountApp = function() {
            if(confirm("Are you absolutely sure you want to delete your HubPipe Account? This cannot be undone.")) {
                if(auth.currentUser) {
                    deleteUser(auth.currentUser).then(() => {
                        alert("Account completely deleted.");
                        location.reload();
                    }).catch(err => alert("Please re-authenticate or log back in before deleting security profiles: " + err.message));
                }
            }
        };