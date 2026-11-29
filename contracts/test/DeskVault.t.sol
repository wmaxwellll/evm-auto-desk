// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../src/DeskVault.sol";

contract DeskVaultTest {
    DeskVault vault;

    function setUp() public {
        vault = new DeskVault();
    }

    function testInitialConfig() public view {
        require(vault.owner() == address(this), "Owner mismatch");
        require(vault.maxPositionBps() == 800, "Default bps mismatch");
    }

    function testUpdatePositionCap() public {
        vault.setMaxPositionBps(1000);
        require(vault.maxPositionBps() == 1000, "Update failed");
    }
}
