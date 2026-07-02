 window.isSignUpMode = false;
        window.currentModalTab = 'dm';

        function toggleMode(event) {
            event.preventDefault();
            window.isSignUpMode = !window.isSignUpMode;
            const submitBtn = document.getElementById('submit-btn');
            const switchText = document.getElementById('switch-text');
            const switchLink = document.getElementById('switch-link');
            const authForm = document.getElementById('auth-form');
            authForm.reset();

            if (window.isSignUpMode) {
                submitBtn.innerText = 'Create Account';
                switchText.innerText = 'Already have an account?';
                switchLink.innerText = 'Sign In';
            } else {
                submitBtn.innerText = 'Sign In';
                switchText.innerText = "Don't have an account?";
                switchLink.innerText = 'Sign Up';
            }
        }

        // VIEW NAVIGATION REDIRECTS
        function switchSidebarView(targetPanel) {
            document.querySelectorAll('.view-panel').forEach(el => el.classList.remove('active-view'));
            document.querySelectorAll('.nav-tab').forEach(el => el.classList.remove('active-tab'));
            
            document.getElementById(`panel-${targetPanel}`).classList.add('active-view');
            document.getElementById(`tab-nav-${targetPanel}`).classList.add('active-tab');

            const actionBtn = document.getElementById('sidebar-action-btn');
            const headerTitle = document.getElementById('panel-title-text');

            if(targetPanel === 'chats') {
                headerTitle.innerText = "Pipelines";
                actionBtn.style.display = "flex";
            } else {
                headerTitle.innerText = targetPanel.charAt(0).toUpperCase() + targetPanel.slice(1);
                actionBtn.style.display = "none";
            }
        }

        // THEME OPTIMIZER
        function toggleAppTheme() {
            const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
            const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';
            document.documentElement.setAttribute('data-theme', nextTheme);
        }

        // FRIENDS LOGIC INTERFACE HANDLERS
        function searchFriendsHandler(event) {
            if(event.key === 'Enter') {
                const query = event.target.value.trim();
                if(!query) return;

                if(!window.friendsList.includes(query)) {
                    window.friendsList.push(query);
                    alert(`Added ${query} to friends list!`);
                }
                event.target.value = '';
                renderFriendsList();
            }
        }

        function renderFriendsList() {
            const container = document.getElementById('friends-list-container');
            if(window.friendsList.length === 0) {
                container.innerHTML = '<p style="font-size:0.85rem; color:var(--text-muted); text-align:center;">No friends active yet.</p>';
                return;
            }
            container.innerHTML = '';
            window.friendsList.forEach(friend => {
                const row = document.createElement('div');
                row.className = 'friend-row';
                row.style.cursor = "pointer";
                row.onclick = () => {
                    window.currentModalTab = 'dm';
                    document.getElementById('modal-input').value = friend;
                    window.createNewChat();
                };
                row.innerHTML = `
                    <img class="friend-avatar" src="https://api.dicebear.com/7.x/bottts/svg?seed=${friend}">
                    <div>
                        <div style="font-weight:600; font-size:0.95rem;">${friend}</div>
                        <div style="font-size:0.75rem; color:var(--accent-orange);">Click to direct message</div>
                    </div>
                `;
                container.appendChild(row);
            });
        }

        function openModal() { document.getElementById('chat-modal').style.display = 'flex'; switchModalTab('dm'); }
        function closeModal() { document.getElementById('chat-modal').style.display = 'none'; document.getElementById('modal-input').value = ''; }
        
        function switchModalTab(type) {
            window.currentModalTab = type;
            const dmTab = document.getElementById('tab-dm');
            const groupTab = document.getElementById('tab-group');
            const label = document.getElementById('modal-input-label');
            const input = document.getElementById('modal-input');

            if (type === 'dm') {
                dmTab.classList.add('active');
                groupTab.classList.remove('active');
                label.innerText = "Recipient's Username";
                input.placeholder = "e.g. alex";
            } else {
                groupTab.classList.add('active');
                dmTab.classList.remove('active');
                label.innerText = "Group Chat Name";
                input.placeholder = "e.g. Dev Team";
            }
        }