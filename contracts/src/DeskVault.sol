// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

contract DeskVault {
    address public owner;
    uint256 public maxPositionBps = 800; // 8.00% cap

    constructor() {
        owner = msg.sender;
    }

    function setMaxPositionBps(uint256 _bps) external {
        require(msg.sender == owner, "Not owner");
        require(_bps <= 10000, "Invalid bps");
        maxPositionBps = _bps;
    }
}
