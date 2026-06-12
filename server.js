const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static(path.join(__dirname, 'public')));

let rooms = {};

io.on('connection', (socket) => {
    socket.emit('update_room_list', Object.values(rooms).map(r => ({ id: r.id, playerLength: Object.keys(r.players).length, status: r.status })));

    socket.on('create_room', (roomName) => {
        if (rooms[roomName]) return socket.emit('error_msg', '房間名稱已存在');
        rooms[roomName] = {
            id: roomName,
            players: {},
            status: 'lobby',
            progress: [0, 0, 0, 0, 0, 0],
            escaped: 0
        };
        joinRoom(socket, roomName);
    });

    socket.on('join_room', (roomName) => {
        if (!rooms[roomName] || rooms[roomName].status !== 'lobby') return socket.emit('error_msg', '無法加入房間');
        joinRoom(socket, roomName);
    });

    function joinRoom(socket, roomName) {
        socket.join(roomName);
        socket.roomName = roomName;
        rooms[roomName].players[socket.id] = {
            id: socket.id,
            x: 0, y: 0,
            angle: 0,
            role: 'survivor',
            isCaught: false,      
            isDowned: false,      
            speedModifier: 1.0    
        };
        io.emit('update_room_list', Object.values(rooms).map(r => ({ id: r.id, playerLength: Object.keys(r.players).length, status: r.status })));
        io.to(roomName).emit('room_info', rooms[roomName]);
    }

    socket.on('start_game', () => {
        const roomName = socket.roomName;
        if (!roomName || !rooms[roomName]) return;
        let room = rooms[roomName];
        let playerIds = Object.keys(room.players);
        
        if (playerIds.length < 2) return socket.emit('error_msg', '至少需要 2 名玩家！');

        room.status = 'playing';
        let hunterIdx = Math.floor(Math.random() * playerIds.length);
        
        playerIds.forEach((id, idx) => {
            if (idx === hunterIdx) {
                room.players[id].role = 'hunter';
                room.players[id].x = 1500; room.players[id].y = 1500;
            } else {
                room.players[id].role = 'survivor';
                room.players[id].x = 200 + Math.random() * 2600;
                room.players[id].y = 200 + Math.random() * 2600;
            }
        });

        io.to(roomName).emit('game_started', room);
    });

    socket.on('player_move', (data) => {
        const roomName = socket.roomName;
        if (!roomName || !rooms[roomName]) return;
        let room = rooms[roomName];
        let p = room.players[socket.id];
        
        if (p) {
            p.x = data.x;
            p.y = data.y;
            p.angle = data.angle;
            if(data.isDowned !== undefined) p.isDowned = data.isDowned;
            if(data.speedModifier !== undefined) p.speedModifier = data.speedModifier;
        }
        
        if (data.repairingIndex !== null && p && !p.isDowned) {
            let idx = data.repairingIndex;
            if (room.progress[idx] < 100) {
                room.progress[idx] += 0.2;
                if (room.progress[idx] >= 100) room.progress[idx] = 100;
            }
        }

        // 每幀檢查：是否所有場上人類都倒地了
        let survivors = Object.values(room.players).filter(pl => pl.role === 'survivor');
        if (survivors.length > 0) {
            let downedCount = survivors.filter(pl => pl.isDowned).length;
            if (downedCount === survivors.length) {
                io.to(roomName).emit('game_over', '監管者 (鬼) 獲得勝利！人類已全部倒地！');
                delete rooms[roomName];
                return;
            }
        }

        socket.to(roomName).emit('room_state_update', room);
    });

    // 擊中玩家事件：不論被勾還是被撞，一律變倒地，永遠不會消失
    socket.on('hit_player', (targetId) => {
        const roomName = socket.roomName;
        if (!roomName || !rooms[roomName]) return;
        let target = rooms[roomName].players[targetId];
        
        if (target && !target.isDowned) {
            target.isDowned = true;
            io.to(roomName).emit('room_state_update', rooms[roomName]);
            io.to(roomName).emit('system_notice', `⚠️ 警告：有隊友倒地了！請速去救援！`);
            
            // 雙重檢查全員倒地
            let survivors = Object.values(rooms[roomName].players).filter(pl => pl.role === 'survivor');
            let downedCount = survivors.filter(pl => pl.isDowned).length;
            if (downedCount === survivors.length) {
                io.to(roomName).emit('game_over', '監管者 (鬼) 獲得勝利！人類已全部倒地！');
                delete rooms[roomName];
            }
        }
    });

    // 救援成功
    socket.on('rescue_success', (targetId) => {
        const roomName = socket.roomName;
        if (!roomName || !rooms[roomName]) return;
        let target = rooms[roomName].players[targetId];
        if (target && target.isDowned) {
            target.isDowned = false;
            target.speedModifier = 0.9; // 復活懲罰：速度減少 10%
            io.to(roomName).emit('room_state_update', rooms[roomName]);
            io.to(roomName).emit('system_notice', `🎉 隊友已被成功救起！(移動速度減少10%)`);
        }
    });

    socket.on('sync_pulled_player', (data) => {
        const roomName = socket.roomName;
        if (!roomName || !rooms[roomName]) return;
        let target = rooms[roomName].players[data.id];
        if (target) {
            target.x = data.x; target.y = data.y;
            io.to(roomName).emit('room_state_update', rooms[roomName]);
        }
    });

    socket.on('escape_player', () => {
        const roomName = socket.roomName;
        if (!roomName || !rooms[roomName]) return;
        let room = rooms[roomName];
        if (room.players[socket.id]) {
            delete room.players[socket.id];
            room.escaped++;
            io.to(roomName).emit('room_state_update', room);
            
            let activeSurvivors = Object.values(room.players).filter(p => p.role === 'survivor');
            if (activeSurvivors.length === 0) {
                io.to(roomName).emit('game_over', '所有人類已離場！遊戲結束。');
                delete rooms[roomName];
            }
        }
    });

    socket.on('disconnect', () => {
        const roomName = socket.roomName;
        if (roomName && rooms[roomName]) {
            delete rooms[roomName].players[socket.id];
            if (Object.keys(rooms[roomName].players).length === 0) delete rooms[roomName];
            else io.to(roomName).emit('room_info', rooms[roomName]);
        }
        io.emit('update_room_list', Object.values(rooms).map(r => ({ id: r.id, playerLength: Object.keys(r.players).length, status: r.status })));
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));