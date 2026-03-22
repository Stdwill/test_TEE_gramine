// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

contract AMyToken is ERC20, Ownable {
    error NotMinter();
    error ZeroAddress();

    mapping(address => bool) public isMinter;

    constructor(address initialOwner)
        ERC20("GoldToken", "GT")
        Ownable(initialOwner)
    {}

    function mint(address to, uint256 amount) external {
        if (!isMinter[msg.sender]) revert NotMinter();
        _mint(to, amount);
    }

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
    }

    function setupMinter(address minter, bool enabled) external onlyOwner {
        if (minter == address(0)) revert ZeroAddress();
        isMinter[minter] = enabled;
    }
}