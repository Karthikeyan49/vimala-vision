<?php
declare(strict_types=1);

/** How a customer pays. Where the money then stands is read from the bills themselves: see Books. */
final class Money
{
    public const METHODS = ['cash' => 'Cash', 'gpay' => 'Google Pay', 'online' => 'Online'];
}
