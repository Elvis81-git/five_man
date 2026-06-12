const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*" }
});

app.use(express.static(path.join(__dirname, 'public')));

// 儲存所有房間資料
// 結構: { roomName: { id, players: { socketId: { x, y, role, username } }, status: 'lobby'|'playing', progress: [0,0,0,0,0], escaped: 0 } }
let rooms = {};

io.on('connection', (socket) => {
    console.log(`玩家連線: ${socket.id}`);

    // 發送目前的房間列表給新連線的玩家
    socket.emit('update_room_list', Object.values(rooms).map(r => ({ id: r.id, playerLength: Object.keys(r.players).length, status: r.status })));

    // 創建房間
    socket.on('create_room', (roomName) => {
        if (rooms[roomName]) {
            socket.emit('error_msg', '房間名稱已存在');
            return;
        }
        rooms[roomName] = {
            id: roomName,
            players: {},
            status: 'lobby',
            progress: [0, 0, 0, 0, 0], // 5個綠圈的進度
            escaped: 0
        };
        joinRoom(socket, roomName);
    });

    // 加入房間
    socket.on('join_room', (roomName) => {
        if (!rooms[roomName]) {
            socket.emit('error_msg', '房間不存在');
            return;
        }
        if (rooms[roomName].status !== 'lobby') {
            socket.emit('error_msg', '遊戲已在進行中');
            return;
        }
        joinRoom(socket, roomName);
    });

    function joinRoom(socket, roomName) {
        socket.join(roomName);
        socket.roomName = roomName;
        rooms[roomName].players[socket.id] = {
            id: socket.id,
            x: 100 + Math.random() * 200,
            y: 100 + Math.random() * 200,
            role: 'survivor',
            isCaught: false
        };
        
        // 廣播更新大廳與房間內資訊
        io.emit('update_room_list', Object.values(rooms).map(r => ({ id: r.id, playerLength: Object.keys(r.players).length, status: r.status })));
        io.to(roomName).emit('room_info', rooms[roomName]);
    }

    // 開始遊戲
    socket.on('start_game', () => {
        const roomName = socket.roomName;
        if (!roomName || !rooms[roomName]) return;

        let room = rooms[roomName];
        let playerIds = Object.keys(room.players);
        
        if (playerIds.length < 2) {
            socket.emit('error_msg', '至少需要 2 名玩家才能開始遊戲！');
            return;
        }

        room.status = 'playing';
        
        // 隨機選一隻鬼
        let hunterIdx = Math.floor(Math.random() * playerIds.length);
        playerIds.forEach((id, idx) => {
            room.players[id].role = (idx === hunterIdx) ? 'hunter' : 'survivor';
            // 給予不同出生點
            if(room.players[id].role === 'hunter') {
                room.players[id].x = 700; room.players[id].y = 500;
            } else {
                room.players[id].x = 100 + idx*50; room.players[id].y = 100;
            }
        });

        io.to(roomName).emit('game_started', room);
        io.emit('update_room_list', Object.values(rooms).map(r => ({ id: r.id, playerLength: Object.keys(r.players).length, status: r.status })));
    });

    // 玩家移動與修機同步
    socket.on('player_move', (data) => {
        const roomName = socket.roomName;
        if (!roomName || !rooms[roomName]) return;

        let room = rooms[roomName];
        if (room.players[socket.id]) {
            room.players[socket.id].x = data.x;
            room.players[socket.id].y = data.y;
        }
        
        // 檢查是否在修機 (綠圈範圍內)
        if (data.repairingIndex !== null) {
            let idx = data.repairingIndex;
            if (room.progress[idx] < 100) {
                room.progress[idx] += 0.2; // 每幀增加些許進度 (約 15 秒滿)
                if (room.progress[idx] >= 100) room.progress[idx] = 100;
            }
        }

        socket.to(roomName).emit('room_state_update', room);
    });

    // 鬼抓人判定
    socket.on('hit_player', (targetId) => {
        const roomName = socket.roomName;
        if (!roomName || !rooms[roomName]) return;
        if (rooms[roomName].players[targetId]) {
            rooms[roomName].players[targetId].isCaught = true;
            io.to(roomName).emit('room_state_update', rooms[roomName]);
            checkGameEnd(roomName);
        }
    });

    // 人類逃脫
    socket.on('escape_player', () => {
        const roomName = socket.roomName;
        if (!roomName || !rooms[roomName]) return;
        let room = rooms[roomName];
        if (room.players[socket.id] && room.players[socket.id].role === 'survivor') {
            delete room.players[socket.id]; // 移除已逃脫玩家
            room.escaped++;
            io.to(roomName).emit('room_state_update', room);
            checkGameEnd(roomName);
        }
    });

    function checkGameEnd(roomName) {
        let room = rooms[roomName];
        let players = Object.values(room.players);
        let survivors = players.filter(p => p.role === 'survivor');
        let activeSurvivors = survivors.filter(p => !p.isCaught);

        if (activeSurvivors.length === 0) {
            io.to(roomName).emit('game_over', '監管者 (鬼) 獲勝！');
            delete rooms[roomName];
        }
    }

    // 斷線處理
    socket.on('disconnect', () => {
        const roomName = socket.roomName;
        if (roomName && rooms[roomName]) {
            delete rooms[roomName].players[socket.id];
            if (Object.keys(rooms[roomName].players).length === 0) {
                delete rooms[roomName];
            } else {
                io.to(roomName).emit('room_info', rooms[roomName]);
            }
        }
        io.emit('update_room_list', Object.values(rooms).map(r => ({ id: r.id, playerLength: Object.keys(r.players).length, status: r.status })));
        console.log(`玩家斷線: ${socket.id}`);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`伺服器運行於 port ${PORT}`));