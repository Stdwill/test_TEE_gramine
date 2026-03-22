// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC20HTLC {
    function mint(address recipient, uint256 amount) external;
    function burn(uint256 amount) external;
    function transfer(address recipient, uint256 amount) external returns (bool);
    function transferFrom(address sender, address recipient, uint256 amount) external returns (bool);
}

contract DualHTLC {
    error ZeroAmount();
    error AmountTooLarge();
    error TimelockTooLarge();
    error ContractNotExist();
    error InvalidStatus();
    error InvalidPreimage();
    error NotRecipient();
    error NotSender();
    error TimelockNotExpired();
    error TimelockExpired();
    error TransferFailed();

    uint8 private constant STATUS_ACTIVE = 1;

    IERC20HTLC public immutable token;

    uint256 public nextSourceId;
    uint256 public nextTargetId;

    // 源链：保留 sender
    struct SourceLock {
        address sender;       // slot 1
        address recipient;    // slot 2
        bytes32 hashLock;     // slot 3
        uint128 amount;       // slot 4
        uint64 timelock;      // slot 4
        uint8 status;         // slot 4
    }

    // 目标链：删除 sender
    struct TargetLock {
        address recipient;    // slot 1
        bytes32 hashLock;     // slot 2
        uint128 amount;       // slot 3
        uint64 timelock;      // slot 3
        uint8 status;         // slot 3
    }

    mapping(bytes32 => SourceLock) public sourceContracts;
    mapping(bytes32 => TargetLock) public targetContracts;

    constructor(IERC20HTLC _token) {
        token = _token;
    }

    // =========================
    // SourceHTLC
    // =========================

    /// @notice 源链锁仓：真实 token 从用户转入合约
    function sourceInitiateHTLC(
        address _recipient,
        uint256 _amount,
        bytes32 _hashLock,
        uint256 _timelock
    ) external returns (bytes32 contractId) {
        if (_amount == 0) revert ZeroAmount();
        if (_amount > type(uint128).max) revert AmountTooLarge();
        if (_timelock > type(uint64).max - block.timestamp) revert TimelockTooLarge();

        unchecked {
            contractId = bytes32(nextSourceId++);
        }

        sourceContracts[contractId] = SourceLock({
            sender: msg.sender,
            recipient: _recipient,
            hashLock: _hashLock,
            amount: uint128(_amount),
            timelock: uint64(block.timestamp + _timelock),
            status: STATUS_ACTIVE
        });

        if (!token.transferFrom(msg.sender, address(this), _amount)) {
            revert TransferFailed();
        }
    }

    /// @notice 源链退款：超时后退回给 sender，并删除源链结构体
    function sourceRefund(bytes32 _sourceContractId) external {
        SourceLock storage c = sourceContracts[_sourceContractId];

        if (c.sender == address(0)) revert ContractNotExist();
        if (c.sender != msg.sender) revert NotSender();
        if (c.status != STATUS_ACTIVE) revert InvalidStatus();
        if (block.timestamp < c.timelock) revert TimelockNotExpired();

        uint256 amount = uint256(c.amount);
        address sender = c.sender;

        delete sourceContracts[_sourceContractId];

        if (!token.transfer(sender, amount)) {
            revert TransferFailed();
        }
    }

    // =========================
    // TargetHTLC
    // =========================

    /// @notice 目标链锁仓：mint 给合约自身
    function targetInitiateHTLC(
        address _recipient,
        uint256 _amount,
        bytes32 _hashLock,
        uint256 _timelock
    ) external returns (bytes32 contractId) {
        if (_amount == 0) revert ZeroAmount();
        if (_amount > type(uint128).max) revert AmountTooLarge();
        if (_timelock > type(uint64).max - block.timestamp) revert TimelockTooLarge();

        unchecked {
            contractId = bytes32(nextTargetId++);
        }

        targetContracts[contractId] = TargetLock({
            recipient: _recipient,
            hashLock: _hashLock,
            amount: uint128(_amount),
            timelock: uint64(block.timestamp + _timelock),
            status: STATUS_ACTIVE
        });

        token.mint(address(this), _amount);
    }

    /// @notice 目标链提款：recipient 提供 preimage，并删除目标链结构体
    function targetWithdraw(bytes32 _targetContractId, bytes32 _preimage) external {
        TargetLock storage c = targetContracts[_targetContractId];

        if (c.recipient == address(0)) revert ContractNotExist();
        if (c.recipient != msg.sender) revert NotRecipient();
        if (c.status != STATUS_ACTIVE) revert InvalidStatus();
        if (block.timestamp >= c.timelock) revert TimelockExpired();
        if (sha256(abi.encodePacked(_preimage)) != c.hashLock) revert InvalidPreimage();

        uint256 amount = uint256(c.amount);
        address recipient = c.recipient;

        delete targetContracts[_targetContractId];

        if (!token.transfer(recipient, amount)) {
            revert TransferFailed();
        }
    }

    /// @notice 目标链退款：超时后直接 burn，并删除目标链结构体
    function targetRefund(bytes32 _targetContractId) external {
        TargetLock storage c = targetContracts[_targetContractId];

        if (c.recipient == address(0)) revert ContractNotExist();
        if (c.status != STATUS_ACTIVE) revert InvalidStatus();
        if (block.timestamp < c.timelock) revert TimelockNotExpired();

        uint256 amount = uint256(c.amount);

        delete targetContracts[_targetContractId];

        token.burn(amount);
    }

    // =========================
    // getters
    // =========================

    function getSourceStatus(bytes32 _contractId) external view returns (uint8) {
        return sourceContracts[_contractId].status;
    }

    function getTargetStatus(bytes32 _contractId) external view returns (uint8) {
        return targetContracts[_contractId].status;
    }
}